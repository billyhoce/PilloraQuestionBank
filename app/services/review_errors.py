"""The error every auto-import review action raises when the job's state or the paper does not
allow it. A module of its own so the review services (confirm, topic draft, review images) can all
raise it without importing each other."""


class ReviewActionError(Exception):
    """A review action (confirm, skip, a topic draft save…) the job's state or the paper does not
    allow; ``status`` is the HTTP code."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message
