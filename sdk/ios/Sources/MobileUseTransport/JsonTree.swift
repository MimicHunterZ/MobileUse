#if !os(iOS) || (DEBUG && targetEnvironment(simulator))
enum JsonTree<Input, Output> {
    case scalar(Output)
    case children([Input], (ArraySlice<Output>) -> Output)

    static func object(_ fields: [String: Input], as build: @escaping ([String: Output]) -> Output) -> Self {
        let keys = fields.keys
        return .children(Array(fields.values)) { build(Dictionary(uniqueKeysWithValues: zip(keys, $0))) }
    }

    private enum Step {
        case enter(Input)
        case finish(Int, (ArraySlice<Output>) -> Output)
    }

    static func map(_ root: Input, _ convert: (Input) throws -> Self) rethrows -> Output {
        var stack = [Step.enter(root)]
        var results: [Output] = []
        while let step = stack.popLast() {
            switch step {
            case .enter(let node):
                switch try convert(node) {
                case .scalar(let result):
                    results.append(result)
                case .children(let items, let build):
                    stack.append(.finish(items.count, build))
                    for item in items.reversed() {
                        stack.append(.enter(item))
                    }
                }
            case .finish(let count, let build):
                let result = build(results.suffix(count))
                results.removeLast(count)
                results.append(result)
            }
        }
        return results[0]
    }
}
#endif
