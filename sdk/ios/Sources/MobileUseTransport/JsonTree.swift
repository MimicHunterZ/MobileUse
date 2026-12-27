#if !os(iOS) || (DEBUG && targetEnvironment(simulator))
enum JsonTree<Input, Output> {
    case scalar(Output)
    case array([Input])
    case object([String: Input])

    private enum Step {
        case enter(Input)
        case finishArray(Int)
        case finishObject([String])
    }

    static func map(
        _ root: Input,
        array: ([Output]) -> Output,
        object: ([String: Output]) -> Output,
        _ convert: (Input) throws -> Self
    ) rethrows -> Output {
        var stack = [Step.enter(root)]
        var results: [Output] = []
        while let step = stack.popLast() {
            switch step {
            case .finishArray(let count):
                let items = Array(results.suffix(count))
                results.removeLast(count)
                results.append(array(items))
            case .finishObject(let keys):
                let dict = Dictionary(uniqueKeysWithValues: zip(keys, results.suffix(keys.count)))
                results.removeLast(keys.count)
                results.append(object(dict))
            case .enter(let node):
                switch try convert(node) {
                case .scalar(let result):
                    results.append(result)
                case .array(let items):
                    stack.append(.finishArray(items.count))
                    for item in items.reversed() {
                        stack.append(.enter(item))
                    }
                case .object(let fields):
                    stack.append(.finishObject(Array(fields.keys)))
                    for value in fields.values.reversed() {
                        stack.append(.enter(value))
                    }
                }
            }
        }
        return results[0]
    }
}
#endif
