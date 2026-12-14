// Generated into the native worker directory only when capture is enabled.
export const pythonEvidenceFields = String.raw`import base64
import weakref

# The writer masks a bounded text prefix before applying its 64 KiB output cap.
_PREFIX = 262144

def _body(value):
    if isinstance(value, str):
        value = value.encode("utf-8")
    if not isinstance(value, (bytes, bytearray)):
        return None
    return {"prefix": base64.b64encode(value[:_PREFIX]).decode("ascii"), "length": len(value)}

def _headers(values):
    result = {}
    size = 0
    for name, value in (values or {}).items():
        name, value = str(name), str(value)
        size += len(name.encode("utf-8")) + len(value.encode("utf-8"))
        if size > 32768:
            break
        result[name] = value
    return result

`;

export const pythonEvidence = pythonEvidenceFields + String.raw`
def _exchange(record, request, method, url, request_body, response, status):
    return dict(kind="exchange", label=record["label"], timestampMs=record["timestampMs"],
                elapsedMs=record["elapsedMs"], code=record["code"], message=record["message"],
                method=str(method), url=str(url), status=status if status and 100 <= status <= 599 else None,
                requestHeaders=_headers(getattr(request, "headers", None)),
                responseHeaders=_headers(getattr(response, "headers", None)), requestBody=_body(request_body))

def locust_exchange(write, record, response, fallback_method, fallback_url, *, omit_query=False):
    from requests.models import Response
    from locust.contrib.fasthttp import FastResponse
    if not isinstance(response, (Response, FastResponse)):
        return
    request = getattr(response, "request", None)
    method = getattr(request, "method", None) or fallback_method
    url = getattr(request, "url", None) or fallback_url
    if not method or not url:
        return
    # Portable query values may be identifiers extracted from an earlier response.
    if omit_query:
        url = str(url).partition("?")[0]
    body = getattr(request, "body", None)
    if request is not None and body is None:
        body = b""
    status = getattr(response, "status_code", None)
    exchange = _exchange(record, request, method, url, body, response, status)
    # requests uses False for unread content. FastHttpUser caches consumed bytes separately.
    cached = getattr(response, "_content", None) if isinstance(response, Response) else getattr(response, "_cached_content", None)
    write(dict(exchange, responseBody=_body(cached) if status else None))

def molotov_exchange(write, record, request, response):
    from aiohttp.payload import BytesPayload
    payload = request.body
    body = b"" if payload is None else getattr(payload, "_value", None) if isinstance(payload, BytesPayload) else None
    exchange = _exchange(record, request, request.method, request.url, body, response, response.status)
    def emit(body):
        write(dict(exchange, responseBody=_body(body)))

    # The response_received event precedes the scenario's own read. Observe the result of
    # that read; an unread, aborted or partially consumed stream has no complete body.
    ref = weakref.ref(response)
    fallback = weakref.finalize(response, emit, None)
    def finish(body):
        if fallback.detach() is not None:
            emit(body)
    original_read = type(response).read
    original_release = type(response).release
    async def read():
        obj = ref()
        complete = getattr(obj.content, "_cursor", None) == 0
        data = await original_read(obj)
        finish(data if complete else None)
        return data
    def release():
        finish(None)
        return original_release(ref())
    response.read = read
    response.release = release
`;
