"""The question number's top lines up with the top edge of the question's first image."""
import io

import pdfplumber
import pypdfium2
import pytest

from app.pdf.layout_engine import Block, LayoutEngine
from app.pdf.sample_data import make_page_png

_DPI = 300


class _Page:
    def __init__(self, key, w, h):
        self.image_key, self.width_px, self.height_px = key, w, h


def _first_ink_row(gray, x0, x1, y0, y1) -> int:
    """Topmost row in the box whose pixels include ink (dark grey)."""
    for y in range(y0, y1):
        if any(gray.getpixel((x, y)) < 128 for x in range(x0, x1)):
            return y
    raise AssertionError("no ink in the box")


@pytest.mark.parametrize("is_question", [True, False], ids=["question", "answer"])
def test_number_top_is_level_with_image_top(is_question):
    pages = {"p1": make_page_png(1760, 400, "Q1")}
    block = Block(label="7", source_label="", pages=[_Page("p1", 1760, 400)])
    engine = LayoutEngine(fit_width=is_question, show_credit=False)
    pdf = engine.render(engine.compute_layout([block]), pages.__getitem__)

    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        page = doc.pages[0]
        image = max(page.images, key=lambda im: im["width"])  # not the chrome logo
        (digit,) = [c for c in page.chars if c["text"] == "7" and c["fontname"].endswith("Bold")]
    assert digit["x1"] < image["x0"]  # the number sits in the left gutter

    px = _DPI / 72
    gray = pypdfium2.PdfDocument(pdf)[0].render(scale=px).to_pil().convert("L")
    image_top = round(image["top"] * px)
    digit_top = _first_ink_row(
        gray,
        round(digit["x0"] * px), round(digit["x1"] * px),
        image_top - 30, round(digit["bottom"] * px),
    )
    assert abs(digit_top - image_top) <= 2  # within 2px (~0.2mm) at 300 DPI
