# -*- coding: utf-8 -*-
"""在服务端首次创建证书，私钥永不传到客户机。"""
from datetime import datetime, timedelta, timezone
import ipaddress
import json
from pathlib import Path
import site

ROOT = Path(__file__).resolve().parent.parent
site.addsitedir(str(ROOT / "deps"))

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID


def create() -> None:
    host = json.loads((ROOT / "server.json").read_text(encoding="utf-8"))["host"]
    key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Ivyea Agent Lite")])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .serial_number(x509.random_serial_number()).public_key(key.public_key())
            .not_valid_before(now - timedelta(hours=1)).not_valid_after(now + timedelta(days=365))
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(host))]), False)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), False)
            .sign(key, hashes.SHA256()))
    with (ROOT / "tls.key").open("xb") as file:
        file.write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                     serialization.NoEncryption()))
    with (ROOT / "tls.crt").open("xb") as file:
        file.write(cert.public_bytes(serialization.Encoding.PEM))
    print(cert.fingerprint(hashes.SHA256()).hex())


if __name__ == "__main__":
    create()
