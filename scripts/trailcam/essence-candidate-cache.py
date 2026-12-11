"""Cache an unpublished companion under a loopback registry for pre-release tests only."""
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import subprocess
from threading import Thread
from urllib.parse import unquote


def seed(engine, version, npm, cache, run):
    archive = Path(engine).read_bytes()
    integrity = 'sha512-' + base64.b64encode(hashlib.sha512(archive).digest()).decode()
    name = '@thesiclab/essence'

    class Registry(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if unquote(self.path) == '/' + name:
                payload = json.dumps({'name': name, 'dist-tags': {'latest': version}, 'versions': {
                    version: {'name': name, 'version': version, 'dist': {'tarball': base + 'engine.tgz',
                                                                         'integrity': integrity}}}}).encode()
                mime = 'application/json'
            elif self.path == '/engine.tgz':
                payload, mime = archive, 'application/octet-stream'
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    with HTTPServer(('127.0.0.1', 0), Registry) as server:
        base = f'http://127.0.0.1:{server.server_port}/'
        scope = f'--@thesiclab:registry={base}'
        serving = Thread(target=server.serve_forever, daemon=True)
        serving.start()
        try:
            run([npm, 'cache', 'add', name + '@' + version, scope, '--cache', cache, '--ignore-scripts',
                 '--no-audit', '--no-fund', '--fetch-retries=0'], stdout=subprocess.DEVNULL)
        finally:
            server.shutdown()
            serving.join()
    return scope
