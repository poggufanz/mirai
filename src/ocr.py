"""Read a PNG from stdin locally. Only the recognised text is written to stdout."""
import ctypes as c
from ctypes.util import find_library
import os
import re
import shutil
import sys


def load(names):
    for name in names:
        try:
            return c.CDLL(find_library(name) or name)
        except OSError:
            pass
    raise RuntimeError("OCR libraries missing")


def bind(lib, name, result, *args):
    function = getattr(lib, name)
    function.argtypes = args
    function.restype = result
    return function


def recognise(png, language):
    # Fedora's desktop can ship libtesseract without the command-line package.
    tess = load(["tesseract", "libtesseract.so.5.5", "libtesseract.so.5"])
    lept = load(["leptonica", "lept", "libleptonica.so.6", "liblept.so.5"])
    ptr, integer, string = c.c_void_p, c.c_int, c.c_char_p
    pix = ptr(bind(lept, "pixReadMem", ptr, string, c.c_size_t)(png, len(png)))
    if not pix:
        raise ValueError("Invalid image")
    handle = bind(tess, "TessBaseAPICreate", ptr)()
    try:
        if not handle or bind(tess, "TessBaseAPIInit3", integer, ptr, string, string)(
            handle, None, language.encode()
        ):
            raise RuntimeError("Language data unavailable")
        bind(tess, "TessBaseAPISetPageSegMode", None, ptr, integer)(handle, 6)
        bind(tess, "TessBaseAPISetImage2", None, ptr, ptr)(handle, pix)
        bind(tess, "TessBaseAPISetSourceResolution", None, ptr, integer)(handle, 160)
        text = bind(tess, "TessBaseAPIGetUTF8Text", ptr, ptr)(handle)
        if not text:
            return ""
        try:
            return c.string_at(text).decode("utf-8", "replace")
        finally:
            bind(tess, "TessDeleteText", None, ptr)(text)
    finally:
        if handle:
            bind(tess, "TessBaseAPIDelete", None, ptr)(handle)
        bind(lept, "pixDestroy", None, c.POINTER(ptr))(c.byref(pix))


if __name__ == "__main__":
    lang = sys.argv[1] if len(sys.argv) > 1 else "eng"
    if not re.fullmatch(r"[a-zA-Z0-9_]+(?:\+[a-zA-Z0-9_]+){0,5}", lang):
        sys.exit(2)
    os.environ["OMP_THREAD_LIMIT"] = "2"
    program = shutil.which("tesseract")
    if program:
        os.execl(program, program, "stdin", "stdout", "-l", lang, "--psm", "6", "--dpi", "160")
    data = sys.stdin.buffer.read(64 * 1024 * 1024)
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        sys.exit(2)
    print(recognise(data, lang).strip())
