import asyncio
import re

import requests
from fastapi import HTTPException

from app.prompts.reply_suggestion import build_reply_messages, INVISIBLE_CHARS, CONTROL_CHARS
from app.schemas.reply import ReplyRequest
from app.services.model_service import call_model

REPLY_TIMEOUT_SECONDS = 40
REPLY_MAX_TOKENS = 1200
REPLY_MAX_CHARS = 4000

_FENCE_LINE = re.compile(r"^[ \t]*(```|~~~)[^\n]*$", re.MULTILINE)
_SUBJECT_LINE = re.compile(r"\A(?:[ \t]*\n)*[ \t]*subject[ \t]*:[^\n]*(?:\n|\Z)", re.IGNORECASE)
_BLANK_RUNS = re.compile(r"\n{3,}")


def clean_reply_text(raw) -> str:
    """Make the model's answer plain text: no fences, no Subject line, capped."""
    if not isinstance(raw, str):
        return ""
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    text = INVISIBLE_CHARS.sub("", text)
    text = CONTROL_CHARS.sub("", text)
    text = _FENCE_LINE.sub("", text)
    text = _SUBJECT_LINE.sub("", text)
    # Lines that held only trailing spaces count as blank when runs are collapsed.
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = _BLANK_RUNS.sub("\n\n", text).strip()
    return text[:REPLY_MAX_CHARS].strip()


async def suggest_reply(data: ReplyRequest, call=call_model) -> dict:
    system, user = build_reply_messages(data.email, data.tone)

    try:
        raw = await asyncio.wait_for(
            call(user, system=system, max_tokens=REPLY_MAX_TOKENS),
            REPLY_TIMEOUT_SECONDS,
        )
    except (asyncio.TimeoutError, TimeoutError):
        raise HTTPException(status_code=504, detail="The model took too long to answer.")
    except HTTPException:
        raise
    except Exception as exc:
        # openai's timeout class is APITimeoutError; Ollama goes through requests
        # (ReadTimeout, ConnectTimeout). Only the type is looked at; the exception
        # text is never logged or returned.
        if type(exc).__name__ == "APITimeoutError" or isinstance(exc, requests.exceptions.Timeout):
            raise HTTPException(status_code=504, detail="The model took too long to answer.")
        raise HTTPException(status_code=503, detail="The model is not available.")

    body = clean_reply_text(raw)
    if not body:
        raise HTTPException(status_code=502, detail="The model gave no usable answer.")

    return {"body": body}
