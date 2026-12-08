/* Minimal OOXML: identifiers and titles are always text, never formulas. */
(function (root) {
  'use strict';
  const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const docRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006/';
  const value = s => Array.from(String(s ?? '').replace(/_x([0-9a-f]{4})_/gi, '_x005F_x$1_')).filter(c => {
    const n = c.codePointAt(0);
    return n === 9 || n === 10 || n === 13 || n >= 32 && n <= 0xD7FF || n >= 0xE000 && n <= 0xFFFD || n >= 0x10000;
  }).join('').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\r/g,'&#13;');
  function build(rows, zip) {
    const body = [['图片编号','标题'], ...rows].map((row, i) => '<row r="' + (i+1) + '">' + row.map((s, j) => '<c r="' + 'AB'[j] + (i+1) + '" t="inlineStr"><is><t xml:space="preserve">' + value(s) + '</t></is></c>').join('') + '</row>').join('');
    const files = {
      '[Content_Types].xml': '<Types xmlns="' + pkg + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      '_rels/.rels': '<Relationships xmlns="' + pkg + 'relationships"><Relationship Id="rId1" Type="' + docRel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml': '<workbook xmlns="' + main + '" xmlns:r="' + docRel + '"><sheets><sheet name="图片标题" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + pkg + 'relationships"><Relationship Id="rId1" Type="' + docRel + '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + main + '"><dimension ref="A1:B' + (rows.length + 1) + '"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="22" customWidth="1"/><col min="2" max="2" width="68" customWidth="1"/></cols><sheetData>' + body + '</sheetData></worksheet>'
    };
    const encoder = new TextEncoder();
    return zip(Object.fromEntries(Object.entries(files).map(([k,v]) => [k,encoder.encode(header + v)])), { level: 3 });
  }
  if (typeof module !== 'undefined') module.exports = { build }; else root.HuiWorkbook = { build };
})(globalThis);
