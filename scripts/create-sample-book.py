import os
import zlib
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = "/home/antigravity/library/data/books/sample-deep-reading"
os.makedirs(OUT_DIR, exist_ok=True)

# 1. Generate a refined Book Cover image (595 x 842 aspect ratio -> 600 x 850)
W, H = 600, 850
cover = Image.new("RGB", (W, H), (24, 21, 18))
draw = ImageDraw.Draw(cover)

# Subtle editorial warm border & spine accent
draw.rectangle([0, 0, 28, H], fill=(168, 98, 32))
draw.rectangle([48, 36, W - 36, H - 36], outline=(198, 162, 110), width=2)
draw.rectangle([58, 46, W - 46, H - 46], outline=(90, 74, 54), width=1)

# Center minimal open-book emblem
cx, cy = W // 2 + 10, 310
draw.arc([cx - 90, cy - 45, cx, cy + 45], 190, 355, fill=(235, 224, 204), width=3)
draw.arc([cx, cy - 45, cx + 90, cy + 45], 185, 350, fill=(235, 224, 204), width=3)
draw.line([cx, cy - 35, cx, cy + 55], fill=(198, 162, 110), width=3)
draw.line([cx - 88, cy - 5, cx - 88, cy + 50], fill=(235, 224, 204), width=2)
draw.line([cx + 88, cy - 5, cx + 88, cy + 50], fill=(235, 224, 204), width=2)
draw.arc([cx - 90, cy + 15, cx, cy + 95], 190, 355, fill=(235, 224, 204), width=2)
draw.arc([cx, cy + 15, cx + 90, cy + 95], 185, 350, fill=(235, 224, 204), width=2)

# Load a clean system font if available
font_paths = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
]
serif_bold = None
serif_reg = None
for fp in font_paths:
    if os.path.exists(fp):
        if "Bold" in fp and not serif_bold:
            serif_bold = fp
        elif not serif_reg:
            serif_reg = fp

f_title = ImageFont.truetype(serif_bold, 44) if serif_bold else ImageFont.load_default()
f_sub = ImageFont.truetype(serif_reg or serif_bold, 20) if (serif_reg or serif_bold) else ImageFont.load_default()
f_small = ImageFont.truetype(serif_reg or serif_bold, 16) if (serif_reg or serif_bold) else ImageFont.load_default()

def center_text(y, text, font, fill):
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    draw.text(((W - tw) // 2 + 10, y), text, font=font, fill=fill)

center_text(135, "SAMPLE EDITION", f_small, (198, 162, 110))
center_text(425, "THE ART OF", f_title, (245, 240, 232))
center_text(482, "DEEP READING", f_title, (245, 240, 232))
draw.line([cx - 60, 560, cx + 60, 560], fill=(168, 98, 32), width=2)
center_text(588, "Notes on Clarity, Memory, and Calm", f_sub, (195, 186, 172))
center_text(745, "library Curated Sample", f_small, (168, 158, 144))

cover_path = os.path.join(OUT_DIR, "cover.jpg")
cover.save(cover_path, "JPEG", quality=92)

# 2. Build a real 6-page PDF: Page 1 is the cover image, Pages 2-6 are real vector text pages
pages_content = [
    {
        "chapter": "CHAPTER ONE",
        "title": "The Quiet Architecture of a Page",
        "paragraphs": [
            "Every great book begins before a single sentence is read. It starts in the quiet moment when you hold a volume in your hands, turn the cover back, and leave the noise of notifications behind.",
            "Deep reading is not a race to reach the final page. It is a deliberate conversation across time between the author who shaped the thought and the reader who gives that thought new life.",
            "When typography is calm, margins have room to breathe, and lighting respects your eyes, comprehension deepens naturally. Your mind stops scanning and starts inhabiting the ideas."
        ]
    },
    {
        "chapter": "CHAPTER TWO",
        "title": "Why Slow Attention Beats Endless Scrolling",
        "paragraphs": [
            "Modern feeds train the brain for quick glances: three seconds on a headline, two seconds on a clip, and an immediate swipe to the next novelty. Over weeks, sustained thought feels unfamiliar.",
            "A focused book reverses that habit. Paragraph by paragraph, an argument unfolds with patience. Concepts connect to earlier chapters, building a durable mental map instead of fleeting trivia.",
            "Set aside twenty quiet minutes each morning or evening. Read with a comfortable text size, mark lines worth remembering, and let one good chapter anchor the rest of your day."
        ]
    },
    {
        "chapter": "CHAPTER THREE",
        "title": "Reading with Your Ears and Multiple Tongues",
        "paragraphs": [
            "Great ideas travel across formats and languages. When your eyes grow tired on a walk or commute, listening to a book like a calm podcast keeps the narrative alive without breaking momentum.",
            "And when you encounter an unfamiliar expression or study a text written outside your native tongue, instant translation turns friction into discovery.",
            "True accessibility means every reader can adjust the page to their eyes, hear the rhythm of sentences aloud, and bridge languages effortlessly."
        ]
    },
    {
        "chapter": "CHAPTER FOUR",
        "title": "Building a Personal Shelf That Lasts",
        "paragraphs": [
            "A personal library is more than a folder of files. Each cover on your shelf carries a memory of where you were when you first opened it and which insight changed how you work or think.",
            "Keep only the books that matter to you. Revisit highlighted passages months later, notice how your perspective has matured, and share meaningful titles with people you care about.",
            "Thank you for testing the library app prototype. You can zoom in on pages, adjust text size up or down two levels, switch light and dark themes, turn pages with 3D motion, translate text, or listen like a podcast."
        ]
    }
]

def pdf_escape(s):
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

def wrap_lines(text, max_chars=66):
    words = text.split(" ")
    lines = []
    cur = ""
    for w in words:
        if len(cur) + len(w) + 1 <= max_chars:
            cur = (cur + " " + w).strip()
        else:
            if cur:
                lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines

objects = []
def add_obj(data):
    objects.append(data)
    return len(objects)

# 1: Catalog (placeholder, updated later)
cat_id = add_obj(b"")
# 2: Pages (placeholder)
pages_id = add_obj(b"")
# 3: Font Regular
font_reg_id = add_obj(b"<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>")
# 4: Font Bold
font_bold_id = add_obj(b"<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >>")
# 5: Font Sans
font_sans_id = add_obj(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")

# 6: Cover Image XObject (DCTDecode raw JPEG bytes!)
with open(cover_path, "rb") as f:
    jpg_bytes = f.read()

img_dict = f"<< /Type /XObject /Subtype /Image /Width {W} /Height {H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {len(jpg_bytes)} >>\nstream\n".encode("latin1") + jpg_bytes + b"\nendstream"
cover_img_id = add_obj(img_dict)

page_ids = []

# Page 1: Cover page full bleed A4 (595 x 842)
cover_stream = b"q 595 0 0 842 0 0 cm /Im1 Do Q"
cover_stream_id = add_obj(f"<< /Length {len(cover_stream)} >>\nstream\n".encode("latin1") + cover_stream + b"\nendstream")
p1_id = add_obj(f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 {cover_img_id} 0 R >> >> /Contents {cover_stream_id} 0 R >>".encode("latin1"))
page_ids.append(p1_id)

# Pages 2..5: Text chapters
for idx, ch in enumerate(pages_content, start=2):
    cmds = []
    cmds.append("BT")
    cmds.append(f"/F3 10 Tf 72 760 Td ({pdf_escape(ch['chapter'])}) Tj")
    cmds.append("ET")
    cmds.append("BT")
    cmds.append(f"/F2 22 Tf 72 730 Td ({pdf_escape(ch['title'])}) Tj")
    cmds.append("ET")
    cmds.append("0.75 w 72 715 m 523 715 l S")

    y = 678
    for para in ch["paragraphs"]:
        lines = wrap_lines(para, 66)
        for line in lines:
            cmds.append(f"BT /F1 13 Tf 72 {y} Td ({pdf_escape(line)}) Tj ET")
            y -= 21
        y -= 14

    cmds.append(f"BT /F3 10 Tf 285 48 Td (Page {idx}) Tj ET")
    stream_bytes = "\n".join(cmds).encode("latin1")
    stream_id = add_obj(f"<< /Length {len(stream_bytes)} >>\nstream\n".encode("latin1") + stream_bytes + b"\nendstream")
    pid = add_obj(
        f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 595 842] "
        f"/Resources << /Font << /F1 {font_reg_id} 0 R /F2 {font_bold_id} 0 R /F3 {font_sans_id} 0 R >> >> "
        f"/Contents {stream_id} 0 R >>".encode("latin1")
    )
    page_ids.append(pid)

kids_str = " ".join(f"{pid} 0 R" for pid in page_ids)
objects[cat_id - 1] = f"<< /Type /Catalog /Pages {pages_id} 0 R >>".encode("latin1")
objects[pages_id - 1] = f"<< /Type /Pages /Kids [ {kids_str} ] /Count {len(page_ids)} >>".encode("latin1")

# Write PDF
pdf_path = os.path.join(OUT_DIR, "book.pdf")
with open(pdf_path, "wb") as out:
    out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i, obj_bytes in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(f"{i} 0 obj\n".encode("latin1"))
        out.write(obj_bytes)
        out.write(b"\nendobj\n")
    xref_pos = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n".encode("latin1"))
    out.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.write(f"{off:010d} 00000 n \n".encode("latin1"))
    out.write(f"trailer\n<< /Size {len(objects) + 1} /Root {cat_id} 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin1"))

print("Generated sample PDF:", pdf_path, "pages:", len(page_ids))
