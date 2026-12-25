#!/usr/bin/env python3
"""
Fast 2 GB Telegram Video Uploader using Pyrogram (MTProto + TgCrypto).
Reads credentials strictly from environment variables:
  - TELEGRAM_BOT_TOKEN
  - TELEGRAM_API_ID
  - TELEGRAM_API_HASH

Usage:
  python3 scripts/pyrogram_uploader.py \
    --chat-id <chat_id> \
    --file <path_to_mp4> \
    --caption <caption_text> \
    [--thumb <path_to_jpg>] \
    [--duration <seconds>] \
    [--width <px>] \
    [--height <px>] \
    [--file-name <display_name.mp4>]

Emits newline-delimited JSON progress events on stdout:
  {"type":"progress","percent":42,"current":...,"total":...}
  {"type":"done","file_id":"...","message_id":123}
"""

import argparse
import asyncio
import json
import os
import sys
import tempfile


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


async def run_upload(args: argparse.Namespace) -> None:
    bot_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    api_id_raw = os.environ.get("TELEGRAM_API_ID", "").strip()
    api_hash = os.environ.get("TELEGRAM_API_HASH", "").strip()

    if not bot_token or not api_id_raw or not api_hash:
        emit({"type": "error", "error": "Missing TELEGRAM_BOT_TOKEN, TELEGRAM_API_ID, or TELEGRAM_API_HASH"})
        sys.exit(2)

    try:
        api_id = int(api_id_raw)
    except ValueError:
        emit({"type": "error", "error": "TELEGRAM_API_ID must be an integer"})
        sys.exit(2)

    from pyrogram import Client  # type: ignore

    session_dir = os.path.join(tempfile.gettempdir(), "studyace-tg")
    os.makedirs(session_dir, exist_ok=True)

    last_pct = -1

    def progress_cb(current: int, total: int) -> None:
        nonlocal last_pct
        if total <= 0:
            return
        pct = min(100, int((current / total) * 100))
        if pct != last_pct and (pct % 2 == 0 or pct >= 99):
            last_pct = pct
            emit({"type": "progress", "percent": pct, "current": current, "total": total})

    chat_target: int | str = args.chat_id
    if isinstance(chat_target, str) and chat_target.lstrip("-").isdigit():
        chat_target = int(chat_target)

    async with Client(
        name="studyace_bot_session",
        api_id=api_id,
        api_hash=api_hash,
        bot_token=bot_token,
        workdir=session_dir,
        in_memory=True,
        no_updates=True,
        max_concurrent_transmissions=6,
    ) as app:
        msg = await app.send_video(
            chat_id=chat_target,
            video=args.file,
            caption=args.caption[:1020] if args.caption else None,
            duration=args.duration or 0,
            width=args.width or 0,
            height=args.height or 0,
            thumb=args.thumb if args.thumb and os.path.isfile(args.thumb) else None,
            file_name=args.file_name or os.path.basename(args.file),
            supports_streaming=True,
            progress=progress_cb,
        )
        file_id = msg.video.file_id if getattr(msg, "video", None) else ""
        emit({"type": "done", "file_id": file_id, "message_id": msg.id})


def main() -> None:
    parser = argparse.ArgumentParser(description="Pyrogram 2GB Telegram Video Uploader")
    parser.add_argument("--chat-id", required=True)
    parser.add_argument("--file", required=True)
    parser.add_argument("--caption", default="")
    parser.add_argument("--thumb", default="")
    parser.add_argument("--duration", type=int, default=0)
    parser.add_argument("--width", type=int, default=0)
    parser.add_argument("--height", type=int, default=0)
    parser.add_argument("--file-name", default="")
    args = parser.parse_args()

    try:
        asyncio.run(run_upload(args))
    except Exception as exc:  # noqa: BLE001
        emit({"type": "error", "error": str(exc)})
        sys.exit(1)


if __name__ == "__main__":
    main()
