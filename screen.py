# Copyright (C) 2021  Qijun Gu

import threading
import time
import base64
import sys
import os
import ctypes

if sys.version_info[0] == 2:
    import StringIO as io_module
    import Queue as queue
else:
    import io
    import queue

if sys.platform in ["win32", "darwin"]:
    from PIL import ImageGrab as ig
    from PIL import ImageDraw
else:
    try:
        import pyscreenshot as ig
    except:
        ig = None


class Screen:
    def __init__(self):
        self.FPS = 20
        self.quality = 70
        self.screenbuf = b""
        self.password = ""
        self.clients = set()
        self.view_only = False
        self.chat_messages = []
        self.input_queue = queue.Queue()

        if sys.version_info[0] == 2:
            self.screenfile = io_module.StringIO()
        else:
            self.screenfile = io.BytesIO()

        if ig is not None:
            threading.Thread(target=self.getframes, daemon=True).start()
            threading.Thread(target=self.process_inputs, daemon=True).start()

    def getframes(self):
        while True:
            try:
                if ig is not None:
                    if sys.platform in ["win32", "darwin"]:
                        im = ig.grab()
                    else:
                        im = ig.grab()

                    self._draw_cursor(im)

                    self.screenfile.seek(0)
                    self.screenfile.truncate(0)
                    im.save(self.screenfile, format="JPEG", quality=self.quality)
                    self.screenbuf = self.screenfile.getvalue()
                time.sleep(1.0 / self.FPS)
            except Exception as e:
                print(f"Frame error: {e}")
                time.sleep(0.5)

    def process_inputs(self):
        while True:
            try:
                if not self.input_queue.empty():
                    event = self.input_queue.get()
                    self._handle_input_event(event)
                time.sleep(0.01)
            except Exception as e:
                print(f"Input processing error: {e}")
                time.sleep(0.01)

    def _handle_input_event(self, event):
        if not isinstance(event, dict):
            return
        
        event_type = event.get('type')
        
        if sys.platform == 'win32':
            try:
                # Get screen resolution
                screen_width = ctypes.windll.user32.GetSystemMetrics(0)
                screen_height = ctypes.windll.user32.GetSystemMetrics(1)
                
                # Handle keyboard input
                if event_type in ['keydown', 'keyup']:
                    key_code = event.get('keyCode', 0)
                    if key_code:
                        flags = 0 if event_type == 'keydown' else 2  # KEYEVENTF_KEYUP = 2
                        ctypes.windll.user32.keybd_event(key_code, 0, flags, 0)
                    return
                
                # Handle mouse input
                # Get relative coordinates and convert to absolute
                rel_x = event.get('x', 0.5)
                rel_y = event.get('y', 0.5)
                x = int(rel_x * screen_width)
                y = int(rel_y * screen_height)
                
                # Clamp to screen bounds
                x = max(0, min(screen_width - 1, x))
                y = max(0, min(screen_height - 1, y))
                
                if event_type in ['click', 'mousedown', 'touchstart']:
                    # Move mouse and click
                    self._mouse_move(x, y)
                    time.sleep(0.05)
                    self._mouse_click(x, y)
                elif event_type == 'mousemove':
                    self._mouse_move(x, y)
                elif event_type == 'wheel':
                    delta = event.get('deltaY', 0)
                    self._mouse_scroll(delta)
            except Exception as e:
                print(f"Error handling input event: {e}")

    def _mouse_move(self, x, y):
        if sys.platform == 'win32':
            try:
                ctypes.windll.user32.SetCursorPos(x, y)
            except:
                pass

    def _mouse_click(self, x, y):
        if sys.platform == 'win32':
            try:
                # Get screen DPI
                hdc = ctypes.windll.user32.GetDC(0)
                dpi_x = ctypes.windll.gdi32.GetDeviceCaps(hdc, 88)
                dpi_y = ctypes.windll.gdi32.GetDeviceCaps(hdc, 90)
                ctypes.windll.user32.ReleaseDC(0, hdc)
                
                # Convert to DPI-adjusted coordinates
                x_dpi = int(x * 65536 / dpi_x * 96)
                y_dpi = int(y * 65536 / dpi_y * 96)
                
                # Simulate left mouse button down
                ctypes.windll.user32.mouse_event(2, x_dpi, y_dpi, 0, 0)
                time.sleep(0.05)
                # Simulate left mouse button up
                ctypes.windll.user32.mouse_event(4, x_dpi, y_dpi, 0, 0)
            except:
                pass

    def _mouse_scroll(self, delta):
        if sys.platform == 'win32':
            try:
                scroll_amount = int(delta * 120)
                ctypes.windll.user32.mouse_event(0x0800, 0, 0, scroll_amount, 0)
            except:
                pass

    def _draw_cursor(self, im):
        if sys.platform != "win32":
            return
        try:
            class POINT(ctypes.Structure):
                _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

            pt = POINT()
            if not ctypes.windll.user32.GetCursorPos(ctypes.byref(pt)):
                return

            x = int(pt.x)
            y = int(pt.y)
            if x < 0 or y < 0 or x >= im.width or y >= im.height:
                return

            d = ImageDraw.Draw(im)
            # Simple arrow cursor with black outline + white fill for visibility on any background.
            outline = [(x, y), (x + 2, y + 18), (x + 6, y + 14), (x + 10, y + 22), (x + 14, y + 20), (x + 10, y + 12), (x + 16, y + 12)]
            fill = [(x + 1, y + 1), (x + 2, y + 16), (x + 6, y + 13), (x + 10, y + 20), (x + 12, y + 19), (x + 8, y + 11), (x + 13, y + 11)]
            d.polygon(outline, fill=(0, 0, 0))
            d.polygon(fill, fill=(255, 255, 255))
        except Exception:
            pass

    def gen(self):
        try:
            return base64.b64encode(self.screenbuf).decode("utf-8")
        except:
            return ""

    def queue_input(self, event):
        self.input_queue.put(event)

    def add_client(self, client_id):
        self.clients.add(client_id)

    def remove_client(self, client_id):
        self.clients.discard(client_id)

    def get_info(self):
        return {
            "fps": self.FPS,
            "quality": self.quality,
            "clients_count": len(self.clients),
            "view_only": self.view_only,
        }


screenlive = Screen()
