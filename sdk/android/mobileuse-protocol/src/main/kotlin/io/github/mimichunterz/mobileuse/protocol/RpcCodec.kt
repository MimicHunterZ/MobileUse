package io.github.mimichunterz.mobileuse.protocol

object RpcCodec {
    fun decode(bytes: ByteArray): RpcMessage = RpcMessage.fromJson(JsonCodec.parse(bytes.decodeToString()))

    fun encode(message: RpcMessage): ByteArray = JsonCodec.stringify(message.toJson()).encodeToByteArray()

    fun encodeTree(
        id: String,
        tree: UiGetTreeResult,
        capacity: Int,
        checkCancelled: (() -> Unit)?,
    ): ByteArray = encodeRpcSuccessResponse(id, capacity, checkCancelled, tree)

    fun error(code: ErrorCode, message: String, data: EvalErrorData?): RpcError =
        RpcError(code = code, message = message, data = data?.toJson()?.entries)

    fun ping(event: RpcEvent): PingParams = PingParams.fromJson(JsonObject(event.params.orEmpty()))

    fun rejection(event: RpcEvent): SessionRejectParams = SessionRejectParams.fromJson(JsonObject(event.params.orEmpty()))

    fun tree(params: Map<String, JsonValue>): UiGetTreeParams {
        val query = UiGetTreeParams.fromJson(JsonObject(params))
        if (params.keys != query.toJson().entries.keys) throw ProtocolDecodeException("Invalid tree request")
        return query
    }

    fun locate(params: Map<String, JsonValue>): UiLocateParams {
        val query = UiLocateParams.fromJson(JsonObject(params))
        if (query.localId <= 0 || params.keys != query.toJson().entries.keys) {
            throw ProtocolDecodeException("Invalid locate request")
        }
        return query
    }

    fun eval(params: Map<String, JsonValue>): AndroidEvalParams {
        val query = AndroidEvalParams.fromJson(JsonObject(params))
        if (query.toJson().entries != params) throw ProtocolDecodeException("Invalid eval request")
        return query
    }
}
