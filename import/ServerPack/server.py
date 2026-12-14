import http.server
import os
import socketserver

def find_root():
    here = os.path.dirname(os.path.abspath(__file__))
    for cand in (os.path.join(here, "dist"), os.path.join(here, "..", "dist")):
        if os.path.isdir(os.path.join(cand, "u")):
            return os.path.abspath(cand)
    return os.path.abspath(os.path.join(here, "dist"))

ROOT = find_root()

PORT = int(os.environ.get("CF_PORT", "8000"))
HOST = "127.0.0.1"


class Handler(http.server.SimpleHTTPRequestHandler):

    def translate_path(self, path):
        cleaned = path.split("?", 1)[0].split("#", 1)[0].replace("\\", "/")
        parts = [p for p in cleaned.split("/") if p and p != ".."]
        return os.path.join(ROOT, *parts) if parts else os.path.join(ROOT, "index.html")

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    print(f"serving {ROOT} on http://{HOST}:{PORT}")
    with Server((HOST, PORT), Handler) as s:
        s.serve_forever()
