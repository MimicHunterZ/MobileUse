import Foundation
import SwiftParser
import SwiftSyntax

final class ViewCalls: SyntaxVisitor {
    let file: String
    let locations: SourceLocationConverter
    var insertions: [(Int, String)] = []

    init(_ tree: SourceFileSyntax, file: String) {
        self.file = file
        locations = SourceLocationConverter(fileName: file, tree: tree)
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: CodeBlockItemSyntax) -> SyntaxVisitorContinueKind {
        guard case .expr(let expression) = node.item, inViewBody(node),
              let call = constructor(expression),
              call.first?.isUppercase == true else { return .visitChildren }
        let location = locations.location(for: expression.positionAfterSkippingLeadingTrivia)
        let site = "file: \(String(reflecting: file)), line: \(location.line), column: \(location.column)"
        insertions.append((expression.positionAfterSkippingLeadingTrivia.utf8Offset, "MobileUseUIKit.markSource("))
        let end = expression.endPositionBeforeTrailingTrivia
        let arguments = ", \(site), call: \(String(reflecting: call)))"
        if expression.is(PostfixIfConfigExprSyntax.self), let next = expression.nextToken(viewMode: .sourceAccurate) {
            // Keep #endif and its trailing comments intact without shifting source lines.
            insertions.append((next.positionAfterSkippingLeadingTrivia.utf8Offset, arguments + "; "))
        } else {
            insertions.append((end.utf8Offset, arguments))
        }
        return .visitChildren
    }

    private func inViewBody(_ item: CodeBlockItemSyntax) -> Bool {
        var insideClosure = false
        var parent = item.parent
        while let node = parent {
            if node.is(ClosureExprSyntax.self) { insideClosure = true }
            if let variable = node.as(VariableDeclSyntax.self) {
                return variable.bindings.contains {
                    $0.pattern.trimmedDescription == "body" &&
                        (insideClosure || $0.typeAnnotation?.type.trimmedDescription != "some Scene")
                } || hasViewBuilder(variable.attributes)
            }
            if let function = node.as(FunctionDeclSyntax.self) {
                return hasViewBuilder(function.attributes)
            }
            parent = node.parent
        }
        return false
    }

    private func hasViewBuilder(_ attributes: AttributeListSyntax) -> Bool {
        attributes.contains { item in
            if let attribute = item.as(AttributeSyntax.self) {
                return attribute.attributeName.lastToken(viewMode: .sourceAccurate)?.text == "ViewBuilder"
            }
            guard let conditional = item.as(IfConfigDeclSyntax.self) else { return false }
            return conditional.clauses.contains { clause in
                guard case .attributes(let nested) = clause.elements else { return false }
                return hasViewBuilder(nested)
            }
        }
    }

    private func constructor(_ expression: ExprSyntax) -> String? {
        if let base = expression.as(PostfixIfConfigExprSyntax.self)?.base {
            return constructor(base)
        }
        guard let call = expression.as(FunctionCallExprSyntax.self) else { return nil }
        if let member = call.calledExpression.as(MemberAccessExprSyntax.self), let base = member.base {
            if base.as(DeclReferenceExprSyntax.self)?.baseName.text == "SwiftUI" {
                return member.declName.baseName.text
            }
            return constructor(base)
        }
        let callee = call.calledExpression.as(GenericSpecializationExprSyntax.self)?.expression ?? call.calledExpression
        return callee.as(DeclReferenceExprSyntax.self)?.baseName.text
    }
}

let root = URL(fileURLWithPath: CommandLine.arguments[1])
let output = URL(fileURLWithPath: CommandLine.arguments[2])
for file in CommandLine.arguments.dropFirst(3) {
    let bytes = try Data(contentsOf: root.appendingPathComponent(file))
    let tree = bytes.withUnsafeBytes { Parser.parse(source: $0.bindMemory(to: UInt8.self)) }
    guard !tree.hasError else {
        FileHandle.standardError.write(Data("Cannot parse \(file) with SwiftSyntax\n".utf8))
        exit(1)
    }
    let calls = ViewCalls(tree, file: file)
    calls.walk(tree)
    var result = Data()
    var start = 0
    for (offset, text) in calls.insertions.sorted(by: { $0.0 < $1.0 }) {
        result.append(bytes[start..<offset])
        result.append(contentsOf: text.utf8)
        start = offset
    }
    result.append(bytes[start...])
    if !calls.insertions.isEmpty { result.append(contentsOf: "\nimport MobileUse\n".utf8) }
    try result.write(to: output.appendingPathComponent(file), options: .atomic)
}
