import os
import re
import http.server
import sys
import time
import threading
import mimetypes
import argparse
import datetime
import ipaddress
import shutil
import socket
import ssl
import subprocess
import tempfile

# Ensure ES modules are served with a JavaScript MIME type (Windows registry
# can otherwise map .js to text/plain, which makes browsers reject modules).
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")

# --- Configuration ---
HOST = "0.0.0.0"  # Listen on all network interfaces (not just localhost)
PORT = 8001
TLS_PORT = 8443
FILE_PREFIX = "index"
FILE_SUFFIX = ".html"
CHECK_INTERVAL = 5  # seconds between file update checks

# Self-signed certificate used by --https. Written next to this script so it
# survives restarts and can be reused no matter which directory it is launched
# from. It is a throwaway dev cert; browsers will warn about it once.
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
CERT_FILE = os.path.join(SCRIPT_DIR, "selfsigned-cert.pem")
KEY_FILE = os.path.join(SCRIPT_DIR, "selfsigned-key.pem")
CERT_DAYS = 825
CERT_COMMON_NAME = "SatSim Local"

# --- 1. Find the file with the highest number ---
def find_highest_version_file():
    """
    Searches the current directory for files matching the pattern
    and returns the one with the highest numerical suffix.
    """
    max_num = -1
    target_filename = None

    # Use a regular expression to find the number in the filename
    pattern = re.compile(rf"^{re.escape(FILE_PREFIX)}(\d+){re.escape(FILE_SUFFIX)}$")

    for filename in os.listdir("."):
        if filename == f"{FILE_PREFIX}{FILE_SUFFIX}":
            num = 0
            if num > max_num:
                max_num = num
                target_filename = filename
            continue
        match = pattern.match(filename)
        if match:
            # Extract the number and convert it to an integer
            try:
                num = int(match.group(1))
                if num > max_num:
                    max_num = num
                    target_filename = filename
            except ValueError:
                # This should not happen with the regex, but it's good practice
                continue

    return target_filename

# --- 1b. Local network discovery for the HTTPS certificate ---
def get_lan_ips():
    """
    Returns the IPv4 addresses this machine is reachable on, so the
    self-signed certificate can cover all of them (subjectAltName) and the
    printed URLs match the network you are actually on.
    """
    ips = {"127.0.0.1"}
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except socket.gaierror:
        pass
    # Opening a UDP socket to a public address sends nothing; it just asks
    # the OS which interface would be used, which is the LAN IP.
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("8.8.8.8", 80))
            ips.add(probe.getsockname()[0])
    except OSError:
        pass
    return sorted(ips)

# --- 1c. Self-signed certificate generation ---
def generate_openssl_config(lan_ips):
    """Writes a temporary OpenSSL config embedding every reachable address."""
    lines = [
        "[req]",
        "distinguished_name = req_dn",
        "prompt = no",
        "[req_dn]",
        f"CN = {CERT_COMMON_NAME}",
        "[v3_req]",
        "subjectAltName = @alt_names",
        "[alt_names]",
        "DNS.1 = localhost",
    ]
    hostname = socket.gethostname()
    if hostname:
        lines.append(f"DNS.2 = {hostname}")
    index = 1
    for ip in sorted(lan_ips):
        lines.append(f"IP.{index} = {ip}")
        index += 1
    handle = tempfile.NamedTemporaryFile("w", suffix=".cnf", delete=False)
    handle.write("\n".join(lines) + "\n")
    handle.close()
    return handle.name

def generate_certificate_with_openssl(lan_ips):
    command = [
        "openssl", "req", "-x509",
        "-newkey", "rsa:2048",
        "-sha256",
        "-nodes",  # no passphrase; the key never leaves the dev machine
        "-days", str(CERT_DAYS),
        "-keyout", KEY_FILE,
        "-out", CERT_FILE,
        "-config", generate_openssl_config(lan_ips),
        "-extensions", "v3_req",
    ]
    subprocess.run(
        command,
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )

def generate_certificate_with_cryptography(lan_ips):
    from cryptography import x509
    from cryptography.x509.oid import NameOID
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = datetime.datetime.now(datetime.timezone.utc)
    names = [x509.DNSName("localhost")]
    names.append(x509.DNSName(socket.gethostname()))
    for ip in lan_ips:
        names.append(x509.IPAddress(ipaddress.ip_address(ip)))
    certificate = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, CERT_COMMON_NAME)]))
        .issuer_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, CERT_COMMON_NAME)]))
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now)
        .not_valid_after(now + datetime.timedelta(days=CERT_DAYS))
        .add_extension(x509.SubjectAlternativeName(names), critical=False)
        .sign(key, hashes.SHA256())
    )
    with open(KEY_FILE, "wb") as handle:
        handle.write(key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        ))
    with open(CERT_FILE, "wb") as handle:
        handle.write(certificate.public_bytes(serialization.Encoding.PEM))

def ensure_certificate(lan_ips):
    """Creates the self-signed certificate once, reusing an existing one."""
    if os.path.exists(CERT_FILE) and os.path.exists(KEY_FILE):
        return
    print("Generating self-signed certificate for HTTPS...")
    if shutil.which("openssl"):
        config_path = generate_openssl_config(lan_ips)
        try:
            generate_certificate_with_openssl(lan_ips)
        except subprocess.CalledProcessError as error:
            message = (error.stderr or b"").decode(errors="replace").strip()
            raise SystemExit(
                "openssl failed to generate a certificate"
                + (f": {message}" if message else "")
                + ".\nFix openssl, or run: pip install cryptography"
            )
        finally:
            os.unlink(config_path)
    else:
        try:
            generate_certificate_with_cryptography(lan_ips)
        except ImportError:
            raise SystemExit(
                "HTTPS needs a self-signed certificate and no generator was found.\n"
                "Install one of:\n"
                "  * the openssl command-line tool, or\n"
                "  * the Python package:  pip install cryptography"
            )
    print(f"Certificate written: {CERT_FILE}")

# --- 2. Create a custom web server handler ---
class CustomHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    """
    A custom handler that serves a specific file when the root URL is requested.
    """
    # Class attributes to track the current file and its modification time
    target_file = None
    current_file_mtime = 0
    lock = threading.Lock()

    def end_headers(self):
        # Always revalidate: browsers heuristically cache static JS modules and
        # will otherwise keep running stale code after edits.
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_GET(self):
        # If the user requests the root directory, serve our target file
        if self.path == '/':
            # Check if the target file exists before trying to serve it
            with CustomHTTPRequestHandler.lock:
                if os.path.exists(self.target_file):
                    self.path = self.target_file  # Trick the parent class into serving our file
                else:
                    self.send_error(404, f"File Not Found: {self.target_file}")
                    return
        
        # For all other paths, use the default behavior (e.g., serving CSS, JS files)
        super().do_GET()

# --- 3. File update checker ---
def check_for_updates():
    """
    Periodically check for file updates and reload if necessary.
    """
    while True:
        time.sleep(CHECK_INTERVAL)
        
        # Check for a higher numbered file
        new_file = find_highest_version_file()
        
        with CustomHTTPRequestHandler.lock:
            if new_file and new_file != CustomHTTPRequestHandler.target_file:
                print(f"New file detected: {new_file}. Reloading...")
                CustomHTTPRequestHandler.target_file = new_file
                CustomHTTPRequestHandler.current_file_mtime = os.path.getmtime(new_file)
            
            # Check if the current file has been modified
            elif os.path.exists(CustomHTTPRequestHandler.target_file):
                current_mtime = os.path.getmtime(CustomHTTPRequestHandler.target_file)
                if current_mtime != CustomHTTPRequestHandler.current_file_mtime:
                    print(f"File {CustomHTTPRequestHandler.target_file} has been modified. Reloading...")
                    CustomHTTPRequestHandler.current_file_mtime = current_mtime

# --- 5. Server construction ---
def build_http_server(port):
    server = http.server.ThreadingHTTPServer((HOST, port), CustomHTTPRequestHandler)
    return server

def build_tls_server(port):
    """Wraps the listening socket in TLS; every connection then speaks HTTPS."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certfile=CERT_FILE, keyfile=KEY_FILE)
    server = http.server.ThreadingHTTPServer((HOST, port), CustomHTTPRequestHandler)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    return server

def print_url_list(label, port, scheme):
    print(f"\n  {label} :{port}")
    print(f"    Local:   {scheme}://localhost:{port}")
    for ip in get_lan_ips():
        print(f"    Network: {scheme}://{ip}:{port}")

def maybe_print_qr(url):
    """Prints a scannable QR code if the optional qrcode package is installed."""
    try:
        import qrcode
    except ImportError:
        return
    code = qrcode.QRCode(border=1)
    code.add_data(url)
    code.print_ascii(invert=True)
    print(f"Scan to open {url}")

# --- 6. Main execution block ---
if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Development server for SatSim. Plain HTTP by default; "
        "add --https for a self-signed TLS server so the phone gyro controls "
        "work over the local network (browsers only expose motion sensors to "
        "secure contexts)."
    )
    parser.add_argument("--port", type=int, default=PORT, help=f"HTTP port (default {PORT})")
    parser.add_argument("--tls-port", type=int, default=TLS_PORT, help=f"HTTPS port (default {TLS_PORT})")
    parser.add_argument(
        "--https", action="store_true",
        help="also serve HTTPS for the phone gyro (HTTP stays available)"
    )
    parser.add_argument(
        "--https-only", action="store_true",
        help="serve HTTPS only, skipping the plain HTTP server"
    )
    args = parser.parse_args()
    want_tls = args.https or args.https_only

    # Find the initial file to serve
    file_to_serve = find_highest_version_file()

    if not file_to_serve:
        print(f"Error: Could not find any files matching '{FILE_PREFIX}*{FILE_SUFFIX}' in the current directory.")
        sys.exit(1)

    # Set the target file and its initial modification time
    CustomHTTPRequestHandler.target_file = file_to_serve
    CustomHTTPRequestHandler.current_file_mtime = os.path.getmtime(file_to_serve)

    # Start the update checker thread
    update_thread = threading.Thread(target=check_for_updates, daemon=True)
    update_thread.start()

    # Build the requested servers. HTTPS goes first so the QR code / URLs can
    # be printed before anything binds; a bad port fails fast this way too.
    servers = []
    if want_tls:
        ensure_certificate(get_lan_ips())
        servers.append(build_tls_server(args.tls_port))
    if not args.https_only:
        servers.append(build_http_server(args.port))

    print(f"Serving '{file_to_serve}' at {HOST} (all interfaces)")
    if not args.https_only:
        print_url_list("HTTP", args.port, "http")
    if want_tls:
        print_url_list("HTTPS (self-signed)", args.tls_port, "https")
        print("""
  Motion sensors (the mobile gyro controls) only work on secure origins,
  which is why plain HTTP is not enough over the local network.

  The certificate is self-signed, so the first visit shows a
  "Your connection is not private" warning. Choose
  Advanced > Proceed to <address> once and the gyro will work.

  Alternatives that avoid the certificate warning:
    * USB tunnel, phone browses http://localhost (localhost counts as a
      secure origin, so the gyro works with plain HTTP):
        adb reverse tcp:{http_port} tcp:{http_port}
      then open http://localhost:{http_port} on the phone
    * Chrome flag chrome://flags/#unsafely-treat-insecure-origin-as-secure,
      add http://<this-pc-ip>:{http_port}, relaunch.""".format(
          tls_port=args.tls_port,
          http_port=args.port,
      ))
        first_ip = next((ip for ip in get_lan_ips() if ip != "127.0.0.1"), None)
        if first_ip:
            maybe_print_qr(f"https://{first_ip}:{args.tls_port}")

    print("\nPress Ctrl+C to stop the server.")

    # Serve the first server on the main thread so Ctrl+C lands there; any
    # additional server runs as a daemon thread that dies with the process.
    try:
        for server in servers[1:]:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
        servers[0].serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        for server in servers:
            server.server_close()
        sys.exit(0)
