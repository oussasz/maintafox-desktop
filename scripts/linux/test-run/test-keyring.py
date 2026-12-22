"""Stand-in for the login keyring (org.freedesktop.secrets) on the TEST box's private bus only.

Implements just what keyring 2.3.3 / secret-service 3.1 call. The test app's keys are kept in a
file of the test folder, readable by you only: test data, never your real keys. Used by
start-test.sh; it refuses to start on the real session bus.
"""

import hashlib
import json
import os
import secrets
import sys

from cryptography.hazmat.primitives import hashes, padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from gi.repository import Gio, GLib

PRIME = int(
    "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD"
    "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED"
    "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE65381FFFFFFFFFFFFFFFF",
    16,
)
ROOT = "/org/freedesktop/secrets"
COLLECTION = ROOT + "/collection/test"
STORE = os.path.join(os.environ["HOME"], "test-keyring.json")
XML = """<node>
 <interface name="org.freedesktop.Secret.Service">
  <method name="OpenSession"><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="v" direction="out"/><arg type="o" direction="out"/></method>
  <method name="CreateCollection"><arg type="a{sv}" direction="in"/><arg type="s" direction="in"/><arg type="o" direction="out"/><arg type="o" direction="out"/></method>
  <method name="SearchItems"><arg type="a{ss}" direction="in"/><arg type="ao" direction="out"/><arg type="ao" direction="out"/></method>
  <method name="Unlock"><arg type="ao" direction="in"/><arg type="ao" direction="out"/><arg type="o" direction="out"/></method>
  <method name="ReadAlias"><arg type="s" direction="in"/><arg type="o" direction="out"/></method>
  <property name="Collections" type="ao" access="read"/>
 </interface>
 <interface name="org.freedesktop.Secret.Collection">
  <method name="SearchItems"><arg type="a{ss}" direction="in"/><arg type="ao" direction="out"/></method>
  <method name="CreateItem"><arg type="a{sv}" direction="in"/><arg type="(oayays)" direction="in"/><arg type="b" direction="in"/><arg type="o" direction="out"/><arg type="o" direction="out"/></method>
  <property name="Items" type="ao" access="read"/>
  <property name="Label" type="s" access="read"/>
  <property name="Locked" type="b" access="read"/>
  <property name="Created" type="t" access="read"/>
  <property name="Modified" type="t" access="read"/>
 </interface>
 <interface name="org.freedesktop.Secret.Item">
  <method name="Delete"><arg type="o" direction="out"/></method>
  <method name="GetSecret"><arg type="o" direction="in"/><arg type="(oayays)" direction="out"/></method>
  <method name="SetSecret"><arg type="(oayays)" direction="in"/></method>
  <property name="Locked" type="b" access="read"/>
  <property name="Attributes" type="a{ss}" access="read"/>
  <property name="Label" type="s" access="read"/>
  <property name="Created" type="t" access="read"/>
  <property name="Modified" type="t" access="read"/>
 </interface>
</node>"""

node = Gio.DBusNodeInfo.new_for_xml(XML)
keys = {}
items = json.load(open(STORE)) if os.path.exists(STORE) else {}
registrations = {}


def save():
    with open(STORE, "w") as fh:
        json.dump(items, fh)


def crypt(key, iv, data, encrypting):
    cipher = Cipher(algorithms.AES(key), modes.CBC(iv))
    if encrypting:
        padder = padding.PKCS7(128).padder()
        data = padder.update(data) + padder.finalize()
        step = cipher.encryptor()
        return step.update(data) + step.finalize()
    step = cipher.decryptor()
    plain = step.update(data) + step.finalize()
    unpadder = padding.PKCS7(128).unpadder()
    return unpadder.update(plain) + unpadder.finalize()


def matching(attributes):
    return [p for p, it in items.items() if all(it["attributes"].get(k) == v for k, v in attributes.items())]


def register(bus, path, interface):
    registrations[(path, interface)] = bus.register_object(
        path, node.lookup_interface(interface), on_call, on_get, None
    )


def on_call(bus, _sender, path, interface, method, params, invocation):
    args = params.unpack()
    reply = lambda sig, *values: invocation.return_value(GLib.Variant(sig, values))
    name = interface.rsplit(".", 1)[-1]
    if method == "OpenSession":
        private = secrets.randbits(1024)
        public = pow(2, private, PRIME).to_bytes(128, "big").lstrip(b"\0")
        shared = pow(int.from_bytes(bytes(args[1]), "big"), private, PRIME).to_bytes(128, "big")
        session = f"{ROOT}/session/s{len(keys)}"
        keys[session] = HKDF(hashes.SHA256(), 16, None, b"").derive(shared)
        reply("(vo)", GLib.Variant("ay", public), session)
    elif method == "ReadAlias":
        reply("(o)", COLLECTION)
    elif method == "CreateCollection":
        reply("(oo)", COLLECTION, "/")
    elif method == "Unlock":
        reply("(aoo)", list(args[0]), "/")
    elif method == "SearchItems" and name == "Service":
        reply("(aoao)", matching(args[0]), [])
    elif method == "SearchItems":
        reply("(ao)", matching(args[0]))
    elif method == "CreateItem":
        properties, (session, iv, value, content_type), replace = args
        attributes = properties.get("org.freedesktop.Secret.Item.Attributes", {})
        found = matching(attributes) if replace else []
        item = found[0] if found else f"{COLLECTION}/i{hashlib.sha256(secrets.token_bytes(16)).hexdigest()[:12]}"
        items[item] = {
            "attributes": attributes,
            "label": properties.get("org.freedesktop.Secret.Item.Label", ""),
            "value": crypt(keys[session], bytes(iv), bytes(value), False).hex(),
            "type": content_type,
        }
        save()
        if not found:
            register(bus, item, "org.freedesktop.Secret.Item")
        reply("(oo)", item, "/")
    elif method == "GetSecret":
        iv = secrets.token_bytes(16)
        value = crypt(keys[args[0]], iv, bytes.fromhex(items[path]["value"]), True)
        reply("((oayays))", (args[0], iv, value, items[path]["type"]))
    elif method == "SetSecret":
        session, iv, value, _ = args[0]
        items[path]["value"] = crypt(keys[session], bytes(iv), bytes(value), False).hex()
        save()
        invocation.return_value(None)
    elif method == "Delete":
        items.pop(path, None)
        save()
        bus.unregister_object(registrations.pop((path, "org.freedesktop.Secret.Item")))
        reply("(o)", "/")


def on_get(_bus, _sender, path, interface, prop):
    if prop == "Collections":
        return GLib.Variant("ao", [COLLECTION])
    if prop == "Items":
        return GLib.Variant("ao", list(items))
    if prop == "Locked":
        return GLib.Variant("b", False)
    if prop == "Attributes":
        return GLib.Variant("a{ss}", items[path]["attributes"])
    if prop == "Label":
        return GLib.Variant("s", items[path]["label"] if path in items else "default")
    return GLib.Variant("t", 0)


os.umask(0o077)
address = os.environ.get("DBUS_SESSION_BUS_ADDRESS", "")
if not address or "/run/user/" in address:
    sys.exit("refusing: this is not the test box's private bus")
connection = Gio.bus_get_sync(Gio.BusType.SESSION)
register(connection, ROOT, "org.freedesktop.Secret.Service")
register(connection, COLLECTION, "org.freedesktop.Secret.Collection")
register(connection, ROOT + "/aliases/default", "org.freedesktop.Secret.Collection")
for existing in items:
    register(connection, existing, "org.freedesktop.Secret.Item")
Gio.bus_own_name_on_connection(
    connection, "org.freedesktop.secrets", Gio.BusNameOwnerFlags.NONE,
    lambda *_: print("secrets ready", flush=True), lambda *_: os._exit(0),  # the box is closing
)
GLib.MainLoop().run()
