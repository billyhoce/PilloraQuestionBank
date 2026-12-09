"""The question number's top lines up with the top edge of the question's first image."""
import pymupdf
import pytest

from app.pdf.layout_engine import Block, LayoutEngine
from app.pdf.sample_data import SamplePage, make_page_png

_DPI = 300


def _first_ink_row(pix, x0, x1, y0, y1) -> int:
    """Topmost pixel row in the box that holds ink (dark grey)."""
    for y in range(y0, y1):
        if any(pix.pixel(x, y)[0] < 128 for x in range(x0, x1)):
            return y
    raise AssertionError("no ink in the box")


@pytest.mark.parametrize("is_question", [True, False], ids=["question", "answer"])
def test_number_top_is_level_with_image_top(is_question):
    pages = {"p1": make_page_png(1760, 400, "Q1")}
    block = Block(label="7", source_label="", pages=[SamplePage("p1", 1760, 400, 1, "question")])
    engine = LayoutEngine(fit_width=is_question, show_credit=False)
    pdf = engine.render(engine.compute_layout([block]), pages.__getitem__)

    page = pymupdf.open(stream=pdf, filetype="pdf")[0]
    image = max((im["bbox"] for im in page.get_image_info()), key=lambda r: r[2] - r[0])  # not the logo
    (digit,) = [r for r in page.search_for("7") if r.x1 <= image[0]]  # the number sits in the left gutter

    px = _DPI / 72
    pix = page.get_pixmap(dpi=_DPI, colorspace=pymupdf.csGRAY)
    image_top = round(image[1] * px)
    digit_top = _first_ink_row(
        pix, round(digit.x0 * px), round(digit.x1 * px), image_top - 30, round(digit.y1 * px)
    )
    assert abs(digit_top - image_top) <= 2  # within 2px (~0.2mm) at 300 DPI
