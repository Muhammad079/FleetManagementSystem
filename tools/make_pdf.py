# Renders data/demo_statement_nov2026.csv as a bank-style PDF (invented bank) to test the PDF parser.
import csv, sys
from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer
from reportlab.lib.styles import getSampleStyleSheet

src = 'data/demo_statement_nov2026.csv'
dst = sys.argv[1] if len(sys.argv) > 1 else 'data/demo_statement_nov2026.pdf'
rows = list(csv.reader(open(src, encoding='utf-8')))
hi = next(i for i, r in enumerate(rows) if r[:1] == ['Date'])
opening = next(r for r in rows if r[0] == 'Opening Balance')[4]
closing = next(r for r in rows if r[0] == 'Closing Balance')[4]
body = [r for r in rows[hi+1:] if r[0] not in ('Closing Balance',)]
def money(v): return '' if v == '' else f"{float(v):,.2f}"
data = [['Date', 'Description', 'Debit', 'Credit', 'Balance']]
data.append(['', 'Opening Balance', '', '', money(opening)])
for r in body: data.append([r[0], r[1], money(r[2]), money(r[3]), money(r[4])])
data.append(['', 'Closing Balance', '', '', money(closing)])
st = getSampleStyleSheet()
doc = SimpleDocTemplate(dst, pagesize=A4, leftMargin=28, rightMargin=28, topMargin=36, bottomMargin=36)
t = Table(data, colWidths=[62, 265, 62, 62, 72], repeatRows=1)
t.setStyle(TableStyle([('FONTSIZE', (0,0), (-1,-1), 7), ('FONTNAME', (0,0), (-1,0), 'Helvetica-Bold'),
  ('ALIGN', (2,0), (-1,-1), 'RIGHT'), ('LINEBELOW', (0,0), (-1,0), 0.6, colors.black),
  ('ROWBACKGROUNDS', (0,1), (-1,-1), [colors.white, colors.HexColor('#f3f3f3')]), ('TOPPADDING', (0,0), (-1,-1), 2), ('BOTTOMPADDING', (0,0), (-1,-1), 2)]))
doc.build([Paragraph('Demo Bank PJSC - Account Statement (invented, for testing)', st['Heading3']), Paragraph('Account AE00 0000 0000 0000 0001 | Period 01/11/2026 - 30/11/2026', st['Normal']), Spacer(1, 8), t])
print('wrote', dst, len(data), 'rows')
