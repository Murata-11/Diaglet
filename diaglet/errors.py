"""Machine-readable errors from the operation and file layers."""


class DiagramError(ValueError):
    """Report a stable code, the affected data path, and a readable message."""

    def __init__(self, code: str, path: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.path = path

    def as_dict(self) -> dict[str, str]:
        return {"code": self.code, "path": self.path, "message": str(self)}
