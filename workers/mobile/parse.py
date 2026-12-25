"""Decode a single UI Automator dump. No device access or filesystem output."""
import hashlib
import json
import re
import sys
from collections import Counter
from xml.etree import ElementTree as ET

AUTH = re.compile(r"密码|验证码|校验码|短信认证|登录验证|身份验证|人脸验证|指纹验证|扫码登录|"
                  r"password|passcode|one.?time.?(?:code|pin)|sms.?code|verification.?code|captcha|(?:^|\W|_)otp(?:$|\W|_)", re.I)
LOGIN = re.compile(r"登录|注册|sign[ -]?(?:in|up)|log[ -]?in", re.I)
ACCOUNT = re.compile(r"账号|帐号|账户|用户[名号]|手机号|邮箱|account|user[_ -]?name|phone|mobile|e[_ -]?mail", re.I)
SEARCH = re.compile(r"搜索|搜一搜|查找|search|query", re.I)
RESTRICTED = re.compile(r"支付|付款|购买|转账|下单|提交|发送|删除|清空|注销|退出|授权|验证身份|同意|"
                        r"pay|purchase|transfer|submit|send|delete|remove|erase|sign[ -]?out|log[ -]?out|authorize", re.I)
CONFIRM = re.compile(r"确[认定]|继续|下一步|允许|接受|(?:好的?|是)$|(?:ok(?:ay)?|yes|accept|agree|confirm|proceed|continue|next)\b", re.I)
SENSITIVE = re.compile(r"\S+@\S+|https?://\S+|(?:\+?\d[ -]?){7,}|(?:token|secret|bearer|密钥)\s*[:= ]\s*\S+", re.I)
BOUNDS = re.compile(r"\[(\d{1,6}),(\d{1,6})\]\[(\d{1,6}),(\d{1,6})\]")


def input_field(node):
    return node.get("editable") == "true" or node.get("class", "").endswith(("EditText", "AutoCompleteTextView"))


def metadata(node):
    key = node.get("resource-id", "").split("/")[-1]
    return " ".join((key, node.get("content-desc", ""), node.get("hint", "")))


def hints(node):
    return metadata(node) + " " + node.get("text", "")


def authentication(nodes):
    if any(n.get("password") == "true" or AUTH.search(hints(n)) for n in nodes):
        return True
    # A navigation link to login next to a search field is not a login form.
    fields = [n for n in nodes if input_field(n) and not SEARCH.search(metadata(n))]
    if not fields:
        return False
    login = [n for n in nodes if LOGIN.search(hints(n))]
    heading = any(n.get("clickable") != "true" and
                  n.get("resource-id", "").split("/")[-1].split("_")[-1].lower() in ("title", "heading", "header")
                  for n in login)
    return heading or (bool(login) and any(ACCOUNT.search(hints(n)) or LOGIN.search(hints(n)) for n in fields))


def label(node):
    if input_field(node):
        return ""
    return " ".join((node.get("content-desc") or node.get("text") or "").split())


def control_name(node):
    return label(node) or " ".join(label(child) for child in node.iter("node")
                                   if child is not node and label(child) and child.get("visible-to-user") != "false")


def rectangle(node):
    bounds = BOUNDS.fullmatch(node.get("bounds", ""))
    return [int(v) for v in bounds.groups()] if bounds else [0] * 4


def role(node):
    cls = node.get("class", "").split(".")[-1]
    if cls in ("CheckBox", "RadioButton", "Switch", "SwitchCompat"):
        return {"CheckBox": "checkbox", "RadioButton": "radio"}.get(cls, "switch")
    if cls in ("Tab", "TabView"):
        return "tab"
    return "button"


def parse(xml, package):
    if b"<!" in xml:
        return {"error": "ANDROID_DUMP_FAILED"}
    root = ET.fromstring(xml)
    nodes = [node for node in root.iter("node") if node.get("visible-to-user") != "false"]
    if root.tag != "hierarchy" or not nodes:
        return {"error": "ANDROID_DUMP_FAILED"}
    if any(n.get("package") != package for n in nodes):
        return {"error": "ANDROID_WRONG_APP"}

    # Check the whole tree before emitting any visible content or action target.
    if authentication(nodes):
        return {"authRequired": True, "controls": [], "signals": [], "truncated": False}
    # Dialog prompts may be siblings of their action panel. Scan before the
    # public limits and do not depend on a particular Android dialog layout.
    risky = any(RESTRICTED.search(hints(n)) or LOGIN.search(hints(n)) for n in nodes)
    # Bind every target to its visible context, including sibling row labels.
    # Ignore incidental changes such as focus outside the target subtree.
    context = hashlib.sha256()
    for n in nodes:
        identity = [n.get(key, "") for key in ("class", "resource-id", "text", "content-desc", "hint", "checked", "selected")]
        context.update(json.dumps(identity, ensure_ascii=False).encode())

    controls, signals = [], []
    # Count duplicates and competing hit areas across the full tree, including
    # controls which won't fit in this observation's public budget.
    names = {n: control_name(n) for n in nodes if n.get("clickable") == "true"}
    counts = Counter(names.values())
    rectangles = {n: rectangle(n) for n in names}
    truncated = False
    for index, n in enumerate(nodes):
        if input_field(n):
            continue
        name = label(n)
        resource = n.get("resource-id", "").split("/")[-1]
        if n.get("clickable") != "true":
            if not name:
                continue
            if len(signals) >= 32 or len(name) > 480:
                truncated = True
                continue
            key = resource.split("_")[-1].lower()
            kind = ("heading" if key in ("title", "header", "heading")
                    else "alert" if key in ("error", "alert")
                    else "status" if key in ("status", "message", "toast")
                    else "region")
            signals.append({"role": kind, "text": SENSITIVE.sub("[隐藏]", name)})
            continue
        if len(controls) >= 80:
            truncated = True
            continue
        name = names[n]
        left, top, right, bottom = rectangles[n]
        x, y = (left + right) // 2, (top + bottom) // 2
        overlap = any(a <= x < c and b <= y < d for other, (a, b, c, d) in rectangles.items() if other is not n)
        restricted = any(RESTRICTED.search(hints(item)) or LOGIN.search(hints(item)) for item in n.iter("node"))
        if risky and (CONFIRM.match(name) or CONFIRM.match(n.get("text", "").strip()) or
                      resource.lower() in ("button1", "positive", "confirm", "ok")):
            restricted = True
        disabled = (not name or counts[name] > 1 or overlap or restricted or len(name) > 160 or SENSITIVE.search(name) is not None or
                    n.get("enabled") != "true" or left >= right or top >= bottom or
                    right > 32768 or bottom > 32768)
        element = {"id": "e" + str(index), "name": SENSITIVE.sub("[隐藏]", name)[:160],
                   "role": role(n), "disabled": disabled}
        if element["role"] in ("radio", "checkbox", "switch"):
            element["checked"] = n.get("checked") == "true"
        elif element["role"] == "tab":
            element["selected"] = n.get("selected") == "true"
        elif n.get("checkable") == "true" or n.get("class", "").endswith("ToggleButton"):
            element["pressed"] = n.get("checked") == "true"
        for key in ("expanded", "pressed"):
            if n.get(key) in ("true", "false"):
                element[key] = n.get(key) == "true"
        fingerprint = context.copy()
        fingerprint.update(ET.tostring(n))
        controls.append({"element": element, "fingerprint": fingerprint.hexdigest(), "x": x, "y": y})
    return {"authRequired": False, "controls": controls, "signals": signals, "truncated": truncated}


if __name__ == "__main__":
    try:
        print(json.dumps(parse(sys.stdin.buffer.read(), sys.argv[1]), ensure_ascii=True))
    except (ET.ParseError, ValueError, RecursionError, LookupError):
        print('{"error":"ANDROID_DUMP_FAILED"}')
