# Copyright (C) 2021  Qijun Gu
#
# This file is part of Screenshare.

from flask import Flask, request, session, jsonify, Response, render_template
from flask_bootstrap import Bootstrap
from flask_socketio import SocketIO, emit
import json
import argparse
from screen import screenlive
import uuid
import time
import subprocess
import re
from collections import deque

secret_key = "f71b10b68b1bc00019cfc50d6ee817e75d5441bd5db0bd83453b398225cede69"

app = Flask(__name__)
app.secret_key = secret_key
Bootstrap(app)
socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading")

screenlive.chat_messages = deque(maxlen=100)
_audio_cmd_cache = None
current_host_sid = None
waiting_viewers = set()


###### Routes ##########################################
@app.route("/")
def welcome():
    session.clear()
    session_id = str(uuid.uuid4())
    session["session_id"] = session_id
    session["access"] = True
    session["username"] = f"User_{session_id[:6]}"

    is_host = request.args.get("mode") == "host" or request.args.get("host") == "1"
    session["is_host"] = is_host

    if is_host:
        session["username"] = "Host"

    return render_template(
        "screen.html",
        session_id=session_id,
        is_host=is_host,
        username=session.get("username", "User"),
    )

@app.route("/screenfeed/", methods=["POST", "GET"])
def screenfeed():
    quality = request.args.get("quality", screenlive.quality, type=int)
    screenlive.quality = quality

    return json.dumps([True, screenlive.gen(), screenlive.get_info()])


@app.route("/stream.mjpg")
def stream_mjpg():
    # Compatibility endpoint for MJPEG clients.
    quality = request.args.get("quality", screenlive.quality, type=int)
    if quality is not None:
        screenlive.quality = max(10, min(95, int(quality)))

    def generate():
        boundary = b"--frame\r\nContent-Type: image/jpeg\r\n\r\n"
        while True:
            frame = screenlive.screenbuf
            if frame:
                yield boundary + frame + b"\r\n"
            time.sleep(max(0.01, 1.0 / max(1, screenlive.FPS)))

    return Response(
        generate(),
        mimetype="multipart/x-mixed-replace; boundary=frame",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
    )


@app.route("/settings/", methods=["POST", "GET"])
def settings():
    if "access" not in session or not session.get("access"):
        return json.dumps([False, "Unauthorized"])

    if request.method == "POST":
        try:
            data = request.get_json()
            if "fps" in data:
                screenlive.FPS = max(1, min(30, int(data["fps"])))
            if "quality" in data:
                screenlive.quality = max(10, min(95, int(data["quality"])))
            if "view_only" in data:
                screenlive.view_only = bool(data["view_only"])
            return json.dumps([True, screenlive.get_info()])
        except Exception as e:
            return json.dumps([False, str(e)])
    else:
        return json.dumps([True, screenlive.get_info()])


@app.route("/chat/send", methods=["POST"])
def send_chat():
    if "access" not in session or not session.get("access"):
        return json.dumps([False, "Unauthorized"])

    try:
        data = request.get_json()
        username = session.get("username", "Anonymous")
        message = data.get("message", "")

        if message.strip():
            screenlive.chat_messages.append(
                {"timestamp": time.time(), "username": username, "message": message}
            )

        return json.dumps([True])
    except Exception as e:
        return json.dumps([False, str(e)])


@app.route("/chat/messages")
def get_chat_messages():
    if "access" not in session or not session.get("access"):
        return json.dumps([False, "Unauthorized"])

    messages = list(screenlive.chat_messages)
    return json.dumps([True, messages])


@app.route("/input/", methods=["POST"])
def handle_input():
    if "access" not in session or not session.get("access"):
        return json.dumps([False, "Unauthorized"])

    if screenlive.view_only:
        return json.dumps([False, "View only mode"])

    try:
        event = request.get_json()
        screenlive.queue_input(event)
        return json.dumps([True])
    except Exception as e:
        return json.dumps([False, str(e)])


@app.route("/stats/")
def get_stats():
    if "access" not in session or not session.get("access"):
        return json.dumps([False, "Unauthorized"])

    return json.dumps([True, screenlive.get_info()])


@app.route("/api/audio/start", methods=["POST"])
def start_audio():
    audio_ok = get_audio_capture_command() is not None
    return jsonify(
        {
            "ok": True,
            "enabled": audio_ok,
            "message": (
                "Audio streaming endpoint is available at /audio.ogg"
                if audio_ok
                else "No capturable system-audio device found for ffmpeg."
            ),
        }
    )


def has_ffmpeg_input_format(fmt_name):
    try:
        out = subprocess.run(
            ["ffmpeg", "-hide_banner", "-formats"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        return re.search(rf"\bD\b.*\b{re.escape(fmt_name)}\b", out.stdout) is not None
    except Exception:
        return False


def list_dshow_audio_devices():
    try:
        out = subprocess.run(
            ["ffmpeg", "-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
            capture_output=True,
            text=True,
            timeout=8,
            check=False,
        )
        text = (out.stdout or "") + "\n" + (out.stderr or "")
        devices = []
        for line in text.splitlines():
            if "(audio)" in line.lower():
                m = re.search(r'"([^"]+)"', line)
                if m:
                    devices.append(m.group(1))
        return devices
    except Exception:
        return []


def get_audio_capture_command():
    global _audio_cmd_cache
    if _audio_cmd_cache is not None:
        return _audio_cmd_cache

    # Preferred on many Windows setups if supported by build.
    if has_ffmpeg_input_format("wasapi"):
        _audio_cmd_cache = [
            "ffmpeg",
            "-loglevel",
            "error",
            "-fflags",
            "nobuffer",
            "-flags",
            "low_delay",
            "-rtbufsize",
            "64k",
            "-f",
            "wasapi",
            "-i",
            "default",
        ]
        return _audio_cmd_cache

    # Fallback: DirectShow audio devices (Stereo Mix / virtual cable / mic).
    devices = list_dshow_audio_devices()
    preferred = [
        "virtual-audio-capturer",
        "stereo mix",
        "what u hear",
    ]
    chosen = None
    for pref in preferred:
        for d in devices:
            if pref in d.lower():
                chosen = d
                break
        if chosen:
            break
    if not chosen and devices:
        chosen = devices[0]

    if chosen:
        _audio_cmd_cache = [
            "ffmpeg",
            "-loglevel",
            "error",
            "-fflags",
            "nobuffer",
            "-flags",
            "low_delay",
            "-rtbufsize",
            "64k",
            "-f",
            "dshow",
            "-i",
            f"audio={chosen}",
        ]
    return _audio_cmd_cache


def stream_system_audio(output_format="ogg"):
    input_cmd = get_audio_capture_command()
    if not input_cmd:
        return

    if output_format == "ogg":
        output_cmd = [
            "-ac",
            "2",
            "-ar",
            "48000",
            "-c:a",
            "libopus",
            "-b:a",
            "96k",
            "-vbr",
            "off",
            "-application",
            "lowdelay",
            "-frame_duration",
            "20",
            "-flush_packets",
            "1",
            "-max_delay",
            "0",
            "-f",
            "ogg",
            "-",
        ]
    else:
        output_cmd = [
            "-ac",
            "2",
            "-ar",
            "48000",
            "-acodec",
            "pcm_s16le",
            "-f",
            "wav",
            "-",
        ]

    cmd = input_cmd + output_cmd
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
    )
    try:
        while True:
            chunk = proc.stdout.read(4096)
            if not chunk:
                break
            yield chunk
    except GeneratorExit:
        pass
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=1)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


@app.route("/audio.wav")
def audio_wav():
    if get_audio_capture_command() is None:
        return Response("No system audio capture device available.", status=503)

    return Response(
        stream_system_audio("wav"),
        mimetype="audio/wav",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
    )


@app.route("/audio.ogg")
def audio_ogg():
    if get_audio_capture_command() is None:
        return Response("No system audio capture device available.", status=503)

    return Response(
        stream_system_audio("ogg"),
        mimetype="audio/ogg",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
    )


@app.route("/favicon.ico")
def favicon():
    return Response(status=204)


@socketio.on("register-role")
def on_register_role(data):
    global current_host_sid
    role = (data or {}).get("role")
    sid = request.sid

    if role == "host":
        current_host_sid = sid
        print(f"[webrtc] host registered: {sid}")
        emit("host-ack", {"ok": True})
        if waiting_viewers:
            for viewer_sid in list(waiting_viewers):
                emit("new-viewer", {"viewer_sid": viewer_sid}, to=current_host_sid)
            waiting_viewers.clear()
        return

    if role == "viewer":
        print(f"[webrtc] viewer registered: {sid}")
        if current_host_sid:
            emit("new-viewer", {"viewer_sid": sid}, to=current_host_sid)
            emit("viewer-ack", {"ok": True})
        else:
            waiting_viewers.add(sid)
            emit("no-host", {"message": "Host is not online."})


@socketio.on("webrtc-offer")
def on_webrtc_offer(data):
    target = (data or {}).get("to")
    if target:
        print(f"[webrtc] offer {request.sid} -> {target}")
        emit(
            "webrtc-offer",
            {"from": request.sid, "sdp": data.get("sdp"), "type": data.get("type")},
            to=target,
        )


@socketio.on("webrtc-answer")
def on_webrtc_answer(data):
    target = (data or {}).get("to")
    if target:
        print(f"[webrtc] answer {request.sid} -> {target}")
        emit(
            "webrtc-answer",
            {"from": request.sid, "sdp": data.get("sdp"), "type": data.get("type")},
            to=target,
        )


@socketio.on("webrtc-ice")
def on_webrtc_ice(data):
    target = (data or {}).get("to")
    if target:
        emit(
            "webrtc-ice",
            {"from": request.sid, "candidate": data.get("candidate")},
            to=target,
        )


@socketio.on("disconnect")
def on_disconnect():
    global current_host_sid
    sid = request.sid
    waiting_viewers.discard(sid)
    if sid == current_host_sid:
        print(f"[webrtc] host disconnected: {sid}")
        current_host_sid = None
        emit("host-offline", {"message": "Host disconnected."}, broadcast=True)
    else:
        print(f"[webrtc] viewer disconnected: {sid}")


@socketio.on("client-log")
def on_client_log(data):
    msg = (data or {}).get("message", "")
    print(f"[client] {request.sid}: {msg}")


### main ###
if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "-p", "--port", help="port, default 5000", type=int, default=5000
    )
    parser.add_argument(
        "-w", "--password", help="password, default no password", default=""
    )
    parser.add_argument(
        "--fps", help="frames per second, default 20", type=int, default=20
    )
    parser.add_argument(
        "--quality", help="jpeg quality, default 70", type=int, default=70
    )
    parser.add_argument(
        "--dev",
        help="run with Flask development server instead of production WSGI",
        action="store_true",
    )

    args = parser.parse_args()
    screenlive.password = args.password
    screenlive.FPS = args.fps
    screenlive.quality = args.quality

    print(f"Screen Share Server")
    print(f"Open http://127.0.0.1:{args.port}/ for viewer")
    print(f"Open http://127.0.0.1:{args.port}/?mode=host for host controls")

    if args.dev:
        socketio.run(app, host="0.0.0.0", port=args.port, debug=False)
    else:
        try:
            from waitress import serve

            print("Running with Waitress (production WSGI server)")
            serve(app, host="0.0.0.0", port=args.port, threads=16)
        except Exception:
            print("Waitress is not installed. Falling back to development server.")
            print("Install Waitress when network/pip is available: python -m pip install waitress")
            socketio.run(app, host="0.0.0.0", port=args.port, debug=False)
