from typing import Literal

from pydantic import BaseModel, Field


class ReplyEmail(BaseModel):
    subject: str = Field(max_length=300)
    sender: str = Field(max_length=200)
    body: str = Field(max_length=8000)


class ReplyRequest(BaseModel):
    email: ReplyEmail
    tone: Literal["neutral", "friendly", "formal", "brief"] = "neutral"


class ReplyResponse(BaseModel):
    body: str
