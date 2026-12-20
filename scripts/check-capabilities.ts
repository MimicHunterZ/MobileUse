import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Node, Parser } from "web-tree-sitter";

import { NodeActionKindValues } from "../protocol/schema/ui.ts";
import { createParser } from "./native-parser.ts";

const repoRoot = resolve(import.meta.dirname, "..");
const sources = {
  kotlin: [
    "sdk/android/mobileuse-*/src/main/**/*.kt",
    "sdk/flutter/mobileuse_flutter/android/src/main/kotlin/**/*.kt",
  ],
  swift: [
    "sdk/ios/Sources/{MobileUse,MobileUseUIKit,MobileUseCore}/**/*.swift",
    "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/**/*.swift",
  ],
  dart: "sdk/flutter/mobileuse_flutter/lib/**/*.dart",
};
type Platform = keyof typeof sources;
export const platformGuidance: Record<Platform, string> = {
  kotlin: "Use View properties, AccessibilityNodeInfo, or Compose SemanticsPropertyKey instead.",
  swift: "Use UIControl, accessibilityTraits, or SwiftUI interaction traits instead.",
  dart: "Use SemanticsData, RenderEditable, or RenderObject capabilities instead.",
};

export function formatViolation(file: string, line: number, platform: Platform): string {
  return `${file}:${line}: ADR 0006: derive actions and state from capabilities instead of component names or types. ${platformGuidance[platform]}`;
}
const classReference =
  /\b(?:simpleName|className|runtimeType|javaClass|qualifiedName|NSStringFromClass|simpleTypeName|type\s*\(\s*of|\w+::class)\b/;
const typeTest = /\b(?:is|as\?)\s+[A-Z]\w*/;
const comparison =
  /==|!=|\bin\b|\b(?:contains|equals|endsWith|startsWith|matches|hasPrefix|hasSuffix)\s*\(/;
const actionWrite =
  /\bactions\b(?:['"]\])?\s*(?:\.(?:add|append|insert|remove|clear)\s*\(|\+=|=\s*(?:\[|listOf\(|<String>\[))|\badd\s*\(\s*(?:(?:\w+\.)?NodeActionKind\.|['"])/;
const stateWrite =
  /\b(?:checked|enabled|focused|selected|scrollable)\b(?:['"]\])?\s*[:=]\s*(?:true|false)\b/;

const bodyTypes = new Set([
  "control_structure_body",
  "statements",
  "expression_statement",
  "block",
]);

function branchBodies(node: Node): Node[] {
  const consequence =
    node.childForFieldName("consequence") ??
    node.namedChildren.find((child) => child && bodyTypes.has(child.type));
  if (!consequence) return [];
  const bodies = [consequence];
  if (node.type === "if_statement" || node.type === "if_expression") {
    const alternative = node.childForFieldName("alternative");
    if (
      alternative &&
      alternative.type !== "if_statement" &&
      alternative.type !== "if_expression"
    ) {
      bodies.push(alternative);
    } else if (!alternative) {
      for (const child of node.namedChildren) {
        if (child && child !== consequence && bodyTypes.has(child.type)) bodies.push(child);
      }
    }
  }
  return bodies;
}

const branches = [
  "if_statement",
  "if_expression",
  "switch_entry",
  "when_entry",
  "switch_statement_case",
];

function directWrites(body: Node, code: string) {
  const chars = code.slice(body.startIndex, body.endIndex).split("");
  for (const branch of body.descendantsOfType(branches)) {
    chars.fill(" ", branch.startIndex - body.startIndex, branch.endIndex - body.startIndex);
  }
  const text = chars.join("");
  return actionWrite.test(text) || stateWrite.test(text);
}

function classAlias(node: Node, condition: string, code: string) {
  for (let block = node.parent; block; block = block.parent) {
    if (block.type !== "statements" && block.type !== "block") continue;
    for (const declaration of block.namedChildren) {
      if (!declaration || declaration.startIndex >= node.startIndex) break;
      if (
        declaration.type !== "property_declaration" &&
        declaration.type !== "local_variable_declaration"
      )
        continue;
      const alias =
        /^(?:(?:late\s+)?(?:val|var|let|final)\s+)?(?:(?:[A-Z]\w*|dynamic)(?:<[^>]+>)?\??\s+)?(\w+)(?:\s*:\s*[^=]+)?\s*=\s*(.*)/.exec(
          code.slice(declaration.startIndex, declaration.endIndex),
        );
      if (
        alias?.[2] &&
        classReference.test(alias[2]) &&
        condition.split(/\W+/).includes(alias[1] ?? "")
      )
        return true;
    }
  }
  return false;
}

export function findViolations(parser: Parser, source: string): number[] {
  const tree = parser.parse(source);
  if (!tree) throw new Error("Cannot parse SDK source");
  try {
    const root = tree.rootNode;
    if (root.hasError) {
      const error = root.descendantsOfType("ERROR")[0];
      throw new Error(
        `Invalid syntax at line ${(error?.startPosition.row ?? root.startPosition.row) + 1}`,
      );
    }
    const chars = source.split("");
    const keys = new Set([
      "actions",
      "state",
      "enabled",
      "checked",
      "focused",
      "selected",
      "scrollable",
      ...NodeActionKindValues,
    ]);
    for (const token of root.descendantsOfType([
      "line_comment",
      "multiline_comment",
      "comment",
      "block_comment",
      "string_literal",
      "line_string_literal",
      "multi_line_string_literal",
    ])) {
      if (!keys.has(token.text.slice(1, -1))) chars.fill(" ", token.startIndex, token.endIndex);
    }
    const code = chars.join("");
    const lines = new Set<number>();
    for (const node of root.descendantsOfType([
      ...branches,
      "assignment",
      "assignment_expression",
      "property_declaration",
      "local_variable_declaration",
    ])) {
      if (!branches.includes(node.type)) {
        const assignment = code.slice(node.startIndex, node.endIndex);
        const target =
          /^(?:(?:late\s+)?(?:val|var|let|final)\s+)?(?:(?:[A-Z]\w*|bool|dynamic)(?:<[^>]+>)?\??\s+)?(?:\w+\.|\w+\[['"])?(?:actions|checked|enabled|focused|selected|scrollable)(?:['"]\])?(?:\s*:\s*[^=]+)?\s*=\s*/.exec(
            assignment,
          );
        if (!target) continue;
        const value = assignment.slice(target[0].length);
        if (
          /^(?:\w+\s+)?is\s+[A-Z]\w*\s*;?$/.test(value) ||
          (comparison.test(value) && (classReference.test(value) || classAlias(node, value, code)))
        )
          lines.add(node.startPosition.row + 1);
        continue;
      }
      const bodies = branchBodies(node);
      const body = bodies[0];
      if (!body || !bodies.some((part) => directWrites(part, code))) continue;
      const switchCase = node.type.endsWith("entry") || node.type === "switch_statement_case";
      const parent = node.type === "switch_statement_case" ? node.parent?.parent : node.parent;
      const subject = switchCase
        ? (parent?.childForFieldName("expr") ??
          parent?.childForFieldName("condition") ??
          parent?.namedChildren.find((child) => child?.type === "when_subject"))
        : null;
      const condition =
        (subject ? `${code.slice(subject.startIndex, subject.endIndex)} ` : "") +
        code.slice(node.startIndex, body.startIndex);
      if (
        ((switchCase || comparison.test(condition)) &&
          (classReference.test(condition) || classAlias(node, condition, code))) ||
        (typeTest.test(condition) && !/&&|,/.test(condition))
      )
        lines.add(node.startPosition.row + 1);
    }
    return [...lines];
  } finally {
    tree.delete();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  for (const platform of Object.keys(sources) as Platform[]) {
    const parser = await createParser(platform);
    const files = globSync(sources[platform], {
      cwd: repoRoot,
      exclude: ["sdk/android/mobileuse-protocol/**"],
    });
    if (!files.length) throw new Error(`No SDK sources for ${platform}`);
    for (const file of files) {
      let violations: number[];
      try {
        violations = findViolations(parser, readFileSync(resolve(repoRoot, file), "utf8"));
      } catch (error) {
        throw new Error(file, { cause: error });
      }
      for (const line of violations) {
        console.error(formatViolation(file, line, platform));
        process.exitCode = 1;
      }
    }
    parser.delete();
  }
}
