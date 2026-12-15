"""Package the standalone worklist, or compare the archive to a fresh build."""
from argparse import ArgumentParser
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
html = root / 'dist' / 'ClaimDesk_Preview.html'
archive = root / 'docs' / 'ClaimDesk_Preview.zip'
parser = ArgumentParser()
parser.add_argument('--check', action='store_true')
if parser.parse_args().check:
    with ZipFile(archive) as zipped:
        if zipped.namelist() != [html.name] or zipped.read(html.name) != html.read_bytes():
            raise SystemExit('Refresh the demo with npm run preview && python3 scripts/package-preview.py')
else:
    with ZipFile(archive, 'w') as zipped:
        info = ZipInfo(html.name)
        info.external_attr = 0o100644 << 16
        zipped.writestr(info, html.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
