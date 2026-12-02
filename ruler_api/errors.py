"""HTTP 层可识别的业务错误。"""

from __future__ import annotations


class ApiError(Exception):
    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        details: dict | list | None = None,
    ):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details

    def to_payload(self) -> dict:
        payload: dict = {"code": self.code, "message": self.message}
        if self.details is not None:
            payload["details"] = self.details
        return payload


def not_found(what: str, ident: str) -> ApiError:
    return ApiError(404, "not_found", f"{what} 不存在: {ident}")


def bad_request(message: str, details: dict | list | None = None) -> ApiError:
    return ApiError(400, "bad_request", message, details)


def conflict(message: str, details: dict | None = None) -> ApiError:
    return ApiError(409, "conflict", message, details)
