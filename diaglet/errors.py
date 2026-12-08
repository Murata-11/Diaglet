"""Machine-readable errors from the operation and file layers."""


class DiagramError(ValueError):
    """Report a stable code, the affected data path, and a readable message."""

    def __init__(self, code: str, path: str, message: str,
                 *, line: int | None = None, column: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.path = path
        self.line = line
        self.column = column

    def as_dict(self) -> dict[str, str | int]:
        result: dict[str, str | int] = {"code": self.code, "path": self.path, "message": str(self)}
        if self.line is not None and self.column is not None:
            result.update(line=self.line, column=self.column)
        return result
