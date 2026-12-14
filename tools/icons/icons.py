# Icon set for WordSpace: 20x20 grid. Tokens: {fg} line colour, {ac} accent, {rd} red, {bg} paper fill.
S = 'fill="none" stroke="{fg}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"'
A = 'fill="none" stroke="{ac}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"'
PAGE = '<path d="M5 2.5h6.5l3.5 3.5v11.5H5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/><path d="M11.5 2.5V6H15" ' + S + '/>'
PAGE_PLAIN = '<rect x="4.5" y="2.5" width="11" height="15" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
LAND_PAGE = '<rect x="2.5" y="4.5" width="15" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
GRID = ('<rect x="2.5" y="3.5" width="15" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
        '<path d="M2.5 7.8h15M2.5 12.2h15M7.5 3.5v13M12.5 3.5v13" ' + S + '/>')
def txt(x, y, s, size, weight='normal', style='normal', col='{fg}', anchor='middle', deco=''):
    return (f'<text x="{x}" y="{y}" font-family="Segoe UI, Arial, sans-serif" font-size="{size}" '
            f'font-weight="{weight}" font-style="{style}" fill="{col}" text-anchor="{anchor}"{deco}>{s}</text>')
def lines(ys, x1, x2, attr=S):
    return ''.join(f'<path d="M{x1} {y}H{x2}" {attr}/>' for y in ys)

I = {}
# ---- file / backstage
I['new'] = PAGE + '<path d="M10 9.5v5M7.5 12h5" ' + A + '/>'
I['open'] = ('<path d="M2.5 15.5v-10a1 1 0 0 1 1-1h4l1.5 1.5h6a1 1 0 0 1 1 1v1.5" ' + S + '/>'
             '<path d="M2.5 15.5l2.3-6.2a1 1 0 0 1 .9-.6h11.4a.7.7 0 0 1 .7.9l-2 5.4a.8.8 0 0 1-.8.5z" fill="{ac}" fill-opacity=".25" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>')
I['save'] = ('<path d="M3.5 3.5h10.5l2.5 2.5v10.5h-13z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
             '<path d="M6.5 3.5v4h6v-4" ' + S + '/><rect x="6" y="11" width="8" height="5.5" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>')
I['saveas'] = I['save'] + '<path d="M12.5 18l5.5-5.5-1.8-1.8-5.5 5.5-.5 2.3z" fill="{bg}" stroke="{fg}" stroke-width="1.2" stroke-linejoin="round"/>'
I['pdf'] = PAGE + '<rect x="2.5" y="10" width="11" height="6" rx="1" fill="{rd}"/>' + txt(8, 14.8, 'PDF', 5, 'bold', col='#ffffff')
I['settings'] = ('<circle cx="10" cy="10" r="2.6" ' + S + '/>'
                 '<path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" ' + S + '/>'
                 '<circle cx="10" cy="10" r="5.3" ' + S + '/>')
I['about'] = '<circle cx="10" cy="10" r="7.5" ' + S + '/><path d="M10 9v5" ' + A + '/><circle cx="10" cy="6.3" r=".9" fill="{ac}"/>'
I['quit'] = '<path d="M8 3.5H4.5v13H8" ' + S + '/><path d="M8 10h9M14 7l3 3-3 3" ' + A + '/>'
I['back'] = '<circle cx="10" cy="10" r="7.5" ' + S + '/><path d="M14 10H6.5M9.5 7l-3 3 3 3" ' + S + '/>'
I['home'] = '<path d="M3 9.5L10 3.5l7 6" ' + S + '/><path d="M5 8v8.5h3.8v-4.5h2.4v4.5H15V8" ' + S + '/>'
# ---- edit
I['undo'] = '<path d="M7 4.5L3.5 8 7 11.5" ' + S + '/><path d="M3.8 8h8.2a4.5 4.5 0 0 1 0 9H8" ' + S + '/>'
I['redo'] = '<path d="M13 4.5L16.5 8 13 11.5" ' + S + '/><path d="M16.2 8H8a4.5 4.5 0 0 0 0 9h4" ' + S + '/>'
I['cut'] = ('<circle cx="6" cy="14.5" r="2.5" ' + S + '/><circle cx="14" cy="14.5" r="2.5" ' + S + '/>'
            '<path d="M7.5 12.5L14.5 2.5M12.5 12.5L5.5 2.5" ' + A + '/>')
I['copy'] = ('<rect x="7" y="6" width="9.5" height="11.5" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
             '<path d="M13 6V3.5a1 1 0 0 0-1-1H4.5a1 1 0 0 0-1 1V13a1 1 0 0 0 1 1H7" ' + S + '/>')
I['paste'] = ('<path d="M7 3.5H4.5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1H9" ' + S + '/><path d="M13 3.5h2.5a1 1 0 0 1 1 1V8" ' + S + '/>'
              '<rect x="7" y="2" width="6" height="3" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<rect x="10" y="9.5" width="7.5" height="8.5" rx="1" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>' + lines([12.5, 15], 12, 15.5, A))
I['selectall'] = '<rect x="3" y="3" width="14" height="14" rx="1" fill="none" stroke="{fg}" stroke-width="1.3" stroke-dasharray="2 1.6"/>' + lines([7.5, 10, 12.5], 6, 14, A)
# ---- font
I['bold'] = txt(10, 15.5, 'B', 14, 'bold')
I['italic'] = txt(10.5, 15.5, 'I', 14, 'normal', 'italic')
I['underline'] = txt(10, 13.5, 'U', 12.5) + '<path d="M4.5 17h11" ' + A + '/>'
I['strike'] = txt(10, 14.5, 'ab', 11) + '<path d="M3 11h14" ' + A + '/>'
I['smallcaps'] = txt(7, 15, 'A', 12) + txt(14, 15, 'A', 8.5)
I['superscript'] = txt(7.5, 16, 'x', 12) + txt(15, 9, '2', 7.5, col='{ac}')
I['subscript'] = txt(7.5, 13.5, 'x', 12) + txt(15, 18, '2', 7.5, col='{ac}')
I['kerning'] = txt(10, 13, 'AV', 10) + '<path d="M4 16.5h12M6 15l-2 1.5L6 18M14 15l2 1.5-2 1.5" ' + A + '/>'
I['spacing'] = txt(10, 12.5, 'A B', 9.5) + '<path d="M3 16h14M5 14.5L3 16l2 1.5M15 14.5l2 1.5-2 1.5" ' + A + '/>'
I['textcolor'] = txt(10, 13.5, 'A', 13) + '<rect x="3.5" y="15.5" width="13" height="3" fill="{rd}"/>'
I['fontgrow'] = txt(8, 15.5, 'A', 13) + '<path d="M14 7l2.5-3 2.5 3" ' + A + '/>'
# ---- paragraph
I['alignleft'] = lines([4, 8, 12, 16], 3, 17) .replace('M3 8H17', 'M3 8H12').replace('M3 16H17', 'M3 16H12')
I['aligncenter'] = '<path d="M3 4h14M6 8h8M3 12h14M6 16h8" ' + S + '/>'
I['alignright'] = '<path d="M3 4h14M8 8h9M3 12h14M8 16h9" ' + S + '/>'
I['alignjustify'] = '<path d="M3 4h14M3 8h14M3 12h14M3 16h14" ' + S + '/>'
I['bullets'] = ('<circle cx="4" cy="5" r="1.4" fill="{ac}"/><circle cx="4" cy="10" r="1.4" fill="{ac}"/><circle cx="4" cy="15" r="1.4" fill="{ac}"/>'
                '<path d="M8 5h9M8 10h9M8 15h9" ' + S + '/>')
I['numbers'] = (txt(4, 7, '1', 5.5, 'bold', col='{ac}') + txt(4, 12, '2', 5.5, 'bold', col='{ac}') + txt(4, 17, '3', 5.5, 'bold', col='{ac}')
                + '<path d="M8 5h9M8 10h9M8 15h9" ' + S + '/>')
I['indentmore'] = '<path d="M3 4h14M9 8h8M9 12h8M3 16h14" ' + S + '/><path d="M3 7.5l3 2.5-3 2.5" ' + A + '/>'
I['indentless'] = '<path d="M3 4h14M9 8h8M9 12h8M3 16h14" ' + S + '/><path d="M6 7.5L3 10l3 2.5" ' + A + '/>'
I['linespacing'] = '<path d="M9 5h8M9 10h8M9 15h8" ' + S + '/><path d="M4.5 3v14M2.8 4.8L4.5 3l1.7 1.8M2.8 15.2l1.7 1.8 1.7-1.8" ' + A + '/>'
I['spacebefore'] = '<path d="M9 9h8M9 13h8M9 17h8" ' + S + '/><path d="M4.5 3v8M2.8 4.8L4.5 3l1.7 1.8M2.8 9.2l1.7 1.8 1.7-1.8" ' + A + '/><path d="M3 3h14" ' + S + '/>'
I['spaceafter'] = '<path d="M9 3h8M9 7h8M9 11h8" ' + S + '/><path d="M4.5 9v8M2.8 10.8L4.5 9l1.7 1.8M2.8 15.2l1.7 1.8 1.7-1.8" ' + A + '/><path d="M3 17h14" ' + S + '/>'
# ---- view
I['read'] = ('<path d="M10 5.5C8 4 5.5 3.8 2.5 4.3v11c3-.5 5.5-.3 7.5 1.2 2-1.5 4.5-1.7 7.5-1.2v-11c-3-.5-5.5-.3-7.5 1.2z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
             '<path d="M10 5.5v11" ' + S + '/>' + lines([7.5, 10], 4.5, 8, A) + lines([7.5, 10], 12, 15.5, A))
I['print'] = PAGE + lines([9, 11.5, 14], 7.5, 12.5, A)
I['web'] = ('<circle cx="10" cy="10" r="7.5" ' + S + '/><ellipse cx="10" cy="10" rx="3.2" ry="7.5" ' + S + '/>'
            '<path d="M2.5 10h15M3.8 6h12.4M3.8 14h12.4" ' + A + '/>')
I['outline'] = ('<path d="M3 4.5h6M6 10h6M9 15.5h8" ' + S + '/><circle cx="3.5" cy="4.5" r="0" ' + S + '/>'
                '<path d="M4 6v4h1.5M7 11.5v4h1.5" ' + A + '/>')
I['code'] = '<path d="M7 5.5L2.5 10 7 14.5M13 5.5l4.5 4.5-4.5 4.5" ' + S + '/><path d="M11.5 3.5l-3 13" ' + A + '/>'
# ---- insert
I['table'] = GRID + '<rect x="3.15" y="4.15" width="13.7" height="3.65" fill="{ac}" fill-opacity=".35"/>'
I['image'] = ('<rect x="2.5" y="3.5" width="15" height="13" rx="1.2" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<circle cx="7" cy="7.8" r="1.6" fill="{rd}"/><path d="M3 15l4.5-4.5 3 3 2.5-2.5 4.5 4.5" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>')
I['shape'] = ('<rect x="2.5" y="8" width="9" height="9" rx=".8" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<circle cx="12.5" cy="7.5" r="5" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3"/>')
I['toc'] = PAGE + '<path d="M7 8.5h4M7 11.5h6M7 14.5h4" ' + S + '/>' + '<path d="M11.5 8.5h1.5M13.5 14.5h0" stroke="{ac}" stroke-width="1.3" stroke-linecap="round" stroke-dasharray=".3 1.5"/>'
I['toc'] = PAGE + '<path d="M7 8.5h3.5M7 11.5h3.5M7 14.5h3.5" ' + S + '/><path d="M11.5 8.5h1.5M11.5 11.5h1.5M11.5 14.5h1.5" ' + A + '/>'
I['header'] = PAGE_PLAIN + '<rect x="6" y="4.3" width="8" height="2.6" rx=".5" fill="{ac}"/>' + lines([10, 12.5, 15], 7, 13)
I['footer'] = PAGE_PLAIN + lines([5.5, 8, 10.5], 7, 13) + '<rect x="6" y="13.1" width="8" height="2.6" rx=".5" fill="{ac}"/>'
I['pagenumber'] = PAGE_PLAIN + lines([5.5, 8], 7, 13) + txt(10, 15.8, '#', 6.5, 'bold', col='{ac}')
I['footnote'] = PAGE_PLAIN + lines([5.5, 8], 7, 13) + '<path d="M7 11h3" ' + S + '/>' + txt(9, 16, '¹', 6, 'bold', col='{ac}') + lines([14.5], 10.5, 13, A)
I['footnote'] = PAGE_PLAIN + lines([5.5, 8], 7, 13) + '<path d="M6.5 11.3h3" stroke="{fg}" stroke-width=".9"/>' + txt(7.5, 15.5, '1', 4.5, 'bold', col='{ac}') + lines([14], 9.5, 13, A)
I['endnote'] = PAGE_PLAIN + lines([5.5, 8, 10.5], 7, 13) + txt(7.5, 15.5, 'i', 4.5, 'bold', col='{ac}') + lines([14], 9.5, 13, A)
I['noteoptions'] = txt(5, 9, '1', 7, 'bold', col='{ac}') + txt(5, 17, '2', 7, 'bold', col='{ac}') + '<path d="M9 6.5h8M9 14.5h8" ' + S + '/><circle cx="13" cy="6.5" r="1.4" fill="{bg}" stroke="{fg}" stroke-width="1.2"/><circle cx="15" cy="14.5" r="1.4" fill="{bg}" stroke="{fg}" stroke-width="1.2"/>'
I['rotateleft'] = '<rect x="7" y="8" width="9.5" height="9" rx=".8" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M4 9.5V7a3.5 3.5 0 0 1 3.5-3.5h3" ' + A + '/><path d="M2.3 7.8L4 9.5l1.7-1.7" ' + A + '/>'
I['rotateright'] = '<rect x="3.5" y="8" width="9.5" height="9" rx=".8" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M16 9.5V7a3.5 3.5 0 0 0-3.5-3.5h-3" ' + A + '/><path d="M14.3 7.8L16 9.5l1.7-1.7" ' + A + '/>'
I['fliph'] = '<path d="M10 2.5v15" stroke="{fg}" stroke-width="1.2" stroke-dasharray="1.5 1.5"/><path d="M8 5v10L2.5 15z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/><path d="M12 5v10h5.5z" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>'
I['flipv'] = '<path d="M2.5 10h15" stroke="{fg}" stroke-width="1.2" stroke-dasharray="1.5 1.5"/><path d="M5 8h10L5 2.5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/><path d="M5 12h10L5 17.5z" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>'
I['crop'] = '<path d="M5.5 2.5v12h12" ' + S + '/><path d="M2.5 5.5h12v12" ' + A + '/>'
# ---- table tools
def gridsmall(extra):
    return ('<rect x="3.5" y="5.5" width="13" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
            '<path d="M3.5 11h13M10 5.5v11" ' + S + '/>' + extra)
PLUS = lambda x, y: f'<circle cx="{x}" cy="{y}" r="3.3" fill="{{ac}}"/><path d="M{x} {y-1.7}v3.4M{x-1.7} {y}h3.4" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>'
CROSS = lambda x, y: f'<circle cx="{x}" cy="{y}" r="3.3" fill="{{rd}}"/><path d="M{x-1.2} {y-1.2}l2.4 2.4M{x+1.2} {y-1.2}l-2.4 2.4" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>'
I['rowabove'] = '<rect x="3.5" y="8.5" width="13" height="9" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M3.5 13h13M10 8.5v9" ' + S + '/>' + PLUS(10, 4)
I['rowbelow'] = '<rect x="3.5" y="2.5" width="13" height="9" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M3.5 7h13M10 2.5v9" ' + S + '/>' + PLUS(10, 16)
I['colleft'] = '<rect x="8.5" y="3.5" width="9" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M8.5 10h9M13 3.5v13" ' + S + '/>' + PLUS(4, 10)
I['colright'] = '<rect x="2.5" y="3.5" width="9" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M2.5 10h9M7 3.5v13" ' + S + '/>' + PLUS(16, 10)
I['deleterow'] = gridsmall('<rect x="4.1" y="6.1" width="11.8" height="4.3" fill="{rd}" fill-opacity=".3"/>') + CROSS(15.5, 15.5)
I['deletecol'] = gridsmall('<rect x="4.1" y="6.1" width="5.3" height="9.8" fill="{rd}" fill-opacity=".3"/>') + CROSS(15.5, 15.5)
I['merge'] = ('<rect x="2.5" y="4.5" width="15" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<path d="M10 4.5v2.5M10 13v2.5" ' + S + '/><path d="M4.5 10h3.5M6.5 8.3L8.2 10 6.5 11.7M15.5 10H12M13.5 8.3L11.8 10l1.7 1.7" ' + A + '/>')
I['split'] = ('<rect x="2.5" y="4.5" width="15" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<path d="M10 4.5v11" ' + S + '/><path d="M8 10H4.5M6.2 8.3L4.5 10l1.7 1.7M12 10h3.5M13.8 8.3l1.7 1.7-1.7 1.7" ' + A + '/>')
I['cellcolor'] = ('<path d="M4 9.5l5.5-5.5 5.5 5.5-5.5 5.5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M16 11.5c.9 1.3 1.4 2.2 1.4 2.8a1.4 1.4 0 0 1-2.8 0c0-.6.5-1.5 1.4-2.8z" fill="{ac}"/><rect x="2.5" y="16" width="15" height="2.5" fill="{ac}"/>')
I['bordercolor'] = ('<rect x="3" y="3" width="11" height="10" fill="none" stroke="{fg}" stroke-width="1.2" stroke-dasharray="1.6 1.4"/>'
                    '<path d="M8 12.5l7-7 1.8 1.8-7 7-2.3.5z" fill="{bg}" stroke="{fg}" stroke-width="1.2" stroke-linejoin="round"/><rect x="2.5" y="16" width="15" height="2.5" fill="{rd}"/>')
I['borderwidth'] = '<path d="M3 4.5h14" stroke="{fg}" stroke-width=".8"/><path d="M3 8.5h14" stroke="{fg}" stroke-width="1.5"/><path d="M3 13h14" stroke="{ac}" stroke-width="2.4"/><path d="M3 17.5h14" stroke="{fg}" stroke-width="1.5" stroke-dasharray="1 1.4"/>'
I['colwidth'] = '<path d="M3 3v14M17 3v14" ' + S + '/><path d="M6 10h8M8 8l-2 2 2 2M12 8l2 2-2 2" ' + A + '/>'
I['rowheight'] = '<path d="M3 3h14M3 17h14" ' + S + '/><path d="M10 6v8M8 8l2-2 2 2M8 12l2 2 2-2" ' + A + '/>'
I['exporttable'] = ('<rect x="2.5" y="4.5" width="11" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                    '<path d="M2.5 10h11M8 4.5v11" ' + S + '/><path d="M11 10h7M15.5 7.5L18 10l-2.5 2.5" ' + A + '/>')
# ---- layout
I['portrait'] = PAGE_PLAIN + lines([6.5, 9, 11.5, 14], 7, 13, A)
I['landscape'] = LAND_PAGE + lines([7.5, 10, 12.5], 5, 15, A)
I['margins'] = PAGE_PLAIN + '<rect x="7" y="5" width="6" height="10" fill="none" stroke="{ac}" stroke-width="1.1" stroke-dasharray="1.4 1.2"/>'
I['pagesize'] = ('<rect x="3" y="4.5" width="8.5" height="12" rx=".8" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                 '<rect x="9" y="2.5" width="8" height="10" rx=".8" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>')
I['pagesetup'] = PAGE_PLAIN + '<rect x="7" y="5" width="6" height="10" fill="none" stroke="{fg}" stroke-width="1" stroke-dasharray="1.3 1.1"/><circle cx="14.5" cy="14.5" r="3.4" fill="{ac}"/><circle cx="14.5" cy="14.5" r="1.1" fill="#ffffff"/>'
I['styles'] = txt(8, 12, 'A', 11, 'bold') + txt(14.5, 12, 'a', 9, col='{ac}') + '<path d="M3 15.5h14M3 18h9" ' + S + '/>'
I['zoomin'] = '<path d="M5 10h10M10 5v10" ' + S + '/>'
I['zoomout'] = '<path d="M5 10h10" ' + S + '/>'
I['collapse'] = '<path d="M5 12.5L10 7.5l5 5" ' + S + '/>'
I['expand'] = '<path d="M5 7.5L10 12.5l5-5" ' + S + '/>'
I['chevrondown'] = '<path d="M6 8l4 4 4-4" ' + S + '/>'
# ---- PDF pages
I['find'] = '<circle cx="8.5" cy="8.5" r="5" ' + S + '/><path d="M12.3 12.3l4.7 4.7" ' + A + '/>'
I['fitwidth'] = (PAGE_PLAIN + '<path d="M2 10h16M4.5 8l-2.5 2 2.5 2M15.5 8l2.5 2-2.5 2" ' + A + '/>')
I['totext'] = (PAGE + lines([9.5, 12, 14.5], 7, 13, A))
I['textedit'] = (txt(7, 13, 'T', 11, 'bold') + '<path d="M11.5 17.5l5.5-5.5-1.8-1.8-5.5 5.5-.4 2.2z" fill="{bg}" stroke="{ac}" stroke-width="1.2" stroke-linejoin="round"/>')
I['textadd'] = (txt(7, 13, 'T', 11, 'bold') + '<path d="M15 9.5v7M11.5 13h7" ' + A + '/>')
I['highlight'] = ('<rect x="2.5" y="11.5" width="15" height="5" rx="1" fill="{ac}" fill-opacity=".35"/>'
                  '<path d="M7 13.5l2.5-9h1l2.5 9M8 10.5h4" ' + S + '/>')
I['note'] = ('<path d="M3.5 3.5h13v9l-4 4h-9z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
             '<path d="M12.5 16.5v-4h4" ' + S + '/>' + lines([7, 9.8], 6, 14, A))
I['eraser'] = ('<path d="M8.5 16.5l-4.5-4.5 7.5-7.5 6 6-6 6z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
               '<path d="M6.5 9.5l6 6" ' + S + '/><path d="M8.5 16.5h9" ' + A + '/>')
I['textdelete'] = (txt(7, 13, 'T', 11, 'bold') + '<path d="M12 10.5l5 5M17 10.5l-5 5" stroke="{rd}" stroke-width="1.5" stroke-linecap="round"/>')
I['pageinsert'] = (PAGE_PLAIN + '<path d="M10 7v6M7 10h6" ' + A + '/>')
I['pagedelete'] = (PAGE_PLAIN + '<path d="M7.5 7.5l5 5M12.5 7.5l-5 5" stroke="{rd}" stroke-width="1.5" stroke-linecap="round"/>')
I['pageup'] = (PAGE_PLAIN + '<path d="M10 13.5v-7M7 9l3-3 3 3" ' + A + '/>')
I['pagedown'] = (PAGE_PLAIN + '<path d="M10 6.5v7M7 11l3 3 3-3" ' + A + '/>')
I['printer'] = ('<path d="M6 7.5V3h8v4.5" ' + S + '/>'
                '<rect x="2.5" y="7.5" width="15" height="6.5" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<rect x="6" y="11.5" width="8" height="5.5" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>'
                '<circle cx="14.8" cy="10" r=".8" fill="{ac}"/>')
I['properties'] = (PAGE + '<circle cx="10" cy="12" r="3" ' + A + '/><path d="M10 10.8v2.6" ' + A + '/>')

LIGHT = {'fg': '#424242', 'ac': '#009933', 'rd': '#D13438', 'bg': '#FFFFFF'}
DARK = {'fg': '#D6D6D6', 'ac': '#00CC66', 'rd': '#F1707B', 'bg': '#2B2B2B'}
def svg(name, colors):
    body = I[name]
    for k, v in colors.items():
        body = body.replace('{' + k + '}', v)
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20">' + body + '</svg>'
I['outline'] = ('<rect x="2.5" y="3" width="3" height="3" rx=".6" fill="{ac}"/><path d="M8 4.5h9" ' + S + '/>'
                '<rect x="5.5" y="8.5" width="3" height="3" rx=".6" fill="{ac}"/><path d="M11 10h6" ' + S + '/>'
                '<rect x="5.5" y="14" width="3" height="3" rx=".6" fill="{ac}"/><path d="M11 15.5h6" ' + S + '/>')
I['bold'] = txt(10, 15.5, 'B', 14, 'bold')
# The program icon (WordSpace - Icon Nutzversion), in the coordinates of its drawing scaled to 20 x 20.
I['app'] = ('<defs><linearGradient id="ws-app-gradient" gradientUnits="userSpaceOnUse" x1="87867.9" y1="87868" x2="512132" y2="512132">'
            '<stop offset="0" stop-color="#009933"/><stop offset="1" stop-color="#00CC66"/></linearGradient></defs>'
            '<g transform="scale(0.0000333333)">'
            '<path fill="url(#ws-app-gradient)" d="M99999.9 0l400000.1 0c55000,0 100000,44999.9 100000,99999.9l0 400000.2c0,55000 -45000,99999.9 -100000,99999.9l-400000.1 0c-55000,0 -99999.9,-44999.9 -99999.9,-99999.9l0 -400000.2c0,-55000 44999.9,-99999.9 99999.9,-99999.9z"/>'
            '<polygon fill="#FFFFFF" points="349941.3,425058.7 399941.3,425058.7 424941.3,375058.8 449941.3,325058.7 474941.3,375058.8 499941.3,425058.7 549941.3,425058.7 549941.3,175058.7 499941.3,175058.7 499941.3,325058.8 449941.3,225058.7 399941.3,325058.8 399941.3,175058.7 349941.3,175058.7"/>'
            '<rect fill="#FFFFFF" x="49941.3" y="175058.6" width="250000" height="50000"/>'
            '<rect fill="#FFFFFF" x="49941.3" y="275058.6" width="250000" height="50000"/>'
            '<rect fill="#FFFFFF" x="49941.3" y="375058.6" width="250000" height="50000"/></g>')
I['zoom'] = '<circle cx="8.5" cy="8.5" r="5.5" ' + S + '/><path d="M12.5 12.5l5 5" ' + S + '/><path d="M6 8.5h5" ' + A + '/>'
I['fontdialog'] = (txt(8, 13, 'A', 12) + '<rect x="11.5" y="11.5" width="6" height="6" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.1"/>'
                   '<path d="M13.3 13.3l2.6 2.6M15.9 13.9v2h-2" ' + A + '/>')
I['multilevel'] = (txt(4, 6.5, '1', 5, 'bold', col='{ac}') + '<path d="M7.5 4.5h10" ' + S + '/>'
                   + txt(7.5, 12, 'a', 5, 'bold', col='{ac}') + '<path d="M10.5 10h7" ' + S + '/>'
                   + txt(11, 17.5, 'i', 5, 'bold', col='{ac}') + '<path d="M13.5 15.5h4" ' + S + '/>')
# ---- layout engine features (text wrapping, table header rows, cell alignment)
I['wrap'] = ('<rect x="2.5" y="4" width="7" height="7" rx="1" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>'
             + lines([4.5, 7.5, 10.5], 12, 17.5) + lines([14, 17], 2.5, 17.5))
I['wrapinline'] = (lines([5, 16], 2.5, 17.5) + '<path d="M2.5 11H5.5M14.5 11H17.5" ' + S + '/>'
                   '<rect x="7" y="8" width="6" height="6" rx="1" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>')
I['wrapleft'] = I['wrap']
I['wrapright'] = ('<rect x="10.5" y="4" width="7" height="7" rx="1" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>'
                  + lines([4.5, 7.5, 10.5], 2.5, 8) + lines([14, 17], 2.5, 17.5))
I['headerrow'] = (GRID + '<rect x="2.5" y="3.5" width="15" height="4.3" fill="{ac}" fill-opacity=".35"/>'
                  '<path d="M14 11.5l1.8 1.8L18 10.5" ' + A + '/>')
I['valigntop'] = ('<rect x="3.5" y="3" width="13" height="14" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>' + lines([6, 8.5], 6, 14, A))
I['valignmiddle'] = ('<rect x="3.5" y="3" width="13" height="14" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>' + lines([8.8, 11.2], 6, 14, A))
I['valignbottom'] = ('<rect x="3.5" y="3" width="13" height="14" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>' + lines([11.5, 14], 6, 14, A))
I['wrapbehind'] = ('<rect x="5" y="5" width="10" height="10" rx="1" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>'
                   + lines([4, 8, 12, 16], 2.5, 17.5))
I['wrapfront'] = (lines([4, 8, 12, 16], 2.5, 17.5) +
                  '<rect x="5" y="5" width="10" height="10" rx="1" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>'
                  '<rect x="5" y="5" width="10" height="10" rx="1" fill="{ac}" fill-opacity=".3"/>')
# ---- columns, comments, speech
I['columns'] = (PAGE_PLAIN + lines([5.5, 8, 10.5, 13, 15.5], 6.5, 9.3) + lines([5.5, 8, 10.5, 13, 15.5], 10.7, 13.5))
BUBBLE = '<path d="M3 4.5h14a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9l-3.5 3v-3H3a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
I['comment'] = BUBBLE + '<path d="M10 7v5M7.5 9.5h5" ' + A + '/>'
I['comments'] = BUBBLE + lines([8, 11], 5.5, 14.5, A)
I['commentdelete'] = BUBBLE + '<path d="M8 7.5l4 4M12 7.5l-4 4" stroke="{rd}" stroke-width="1.4" stroke-linecap="round"/>'
I['commentprev'] = BUBBLE + '<path d="M11.5 7l-2.5 2.5 2.5 2.5" ' + A + '/>'
I['commentnext'] = BUBBLE + '<path d="M8.5 7l2.5 2.5-2.5 2.5" ' + A + '/>'
I['commentreply'] = BUBBLE + '<path d="M12.5 11.5v-1a2 2 0 0 0-2-2H7.5M9.5 6.5l-2 2 2 2" ' + A + '/>'
I['commentdone'] = BUBBLE + '<path d="M7 9.5l2 2 4-4" ' + A + '/>'
I['commentreopen'] = BUBBLE + '<path d="M12.5 9.5a2.5 2.5 0 1 1-1-2M11.5 5.8v1.9h-1.9" ' + A + '/>'

# Reference management (bibliography.js)
I['sources'] = ('<rect x="3" y="3.5" width="3.5" height="13" rx=".5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<rect x="7.5" y="3.5" width="3.5" height="13" rx=".5" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3"/>'
                '<path d="M12.6 5.2l3.2-.9 2.7 11.6-3.2.9z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>')
I['citation'] = (lines([5, 9, 13], 3, 10) + '<path d="M3 17h7" ' + S + '/>'
                 + '<path d="M12.5 9.5c0-2 .8-3.3 2.3-4M12.5 9.5h2v2.3h-2zM15.8 9.5c0-2 .8-3.3 2.3-4M15.8 9.5h2v2.3h-2z" fill="{ac}" stroke="{ac}" stroke-width="1.1" stroke-linejoin="round"/>')
I['bibliography'] = (PAGE_PLAIN + '<path d="M7 5.5h6" ' + A + '/>' + lines([8.5, 11.5, 14.5], 7, 13)
                     + '<path d="M8.3 10h4.7M8.3 13h4.7" stroke="{fg}" stroke-width=".9" stroke-linecap="round"/>')
I['updatefields'] = ('<path d="M15.5 8a6 6 0 0 0-11-1.5" ' + A + '/><path d="M4.2 3.5v3.3h3.3" ' + A + '/>'
                     '<path d="M4.5 12a6 6 0 0 0 11 1.5" ' + A + '/><path d="M15.8 16.5v-3.3h-3.3" ' + A + '/>')

I['readaloud'] = ('<path d="M3 8h3l4-3.5v11L6 12H3z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M13 7.5a3.5 3.5 0 0 1 0 5M15 5.5a6.3 6.3 0 0 1 0 9" ' + A + '/>')
# ---- proofing
I['spelling'] = (txt(9.5, 10.5, 'abc', 7.5, 'bold') +
                 '<path d="M3 14.5l1.5 1.5 1.5-1.5 1.5 1.5 1.5-1.5 1.5 1.5 1.5-1.5 1.5 1.5 1.5-1.5 1.5 1.5" fill="none" stroke="{rd}" stroke-width="1.2" stroke-linejoin="round"/>')
I['nextissue'] = (txt(7, 9.5, 'ab', 6.5, 'bold') + '<path d="M2.5 13h9" stroke="{rd}" stroke-width="1.2" stroke-dasharray="1.5 1"/>'
                  '<path d="M13 7.5l4 3.5-4 3.5" ' + A + '/>')
I['language'] = ('<circle cx="10" cy="10" r="7" ' + S + '/><path d="M3 10h14M10 3c-2.5 2-2.5 12 0 14M10 3c2.5 2 2.5 12 0 14" ' + S + '/>')
# ---- citations and bibliography
I['citation'] = (txt(6.5, 12, '“', 13, 'bold', col='{ac}') + '<path d="M10 7h7M10 10h7M10 13h5" ' + S + '/>'
                 + txt(14.5, 18, 'S.', 5, 'bold'))
I['sources'] = ('<rect x="2.5" y="4" width="3.5" height="13" rx=".5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<rect x="6.5" y="3" width="3.5" height="14" rx=".5" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3"/>'
                '<path d="M11.2 5.2l3.4-.9 2.9 12.2-3.4.9z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>')
I['bibliography'] = PAGE + '<path d="M7 9h6M7 12h6M7 15h4" ' + S + '/>' + '<path d="M6.8 8.2v1.6M6.8 11.2v1.6M6.8 14.2v1.6" ' + A + '/>'
I['update'] = ('<path d="M15.5 8a6 6 0 0 0-10.7-2.2M4.5 12a6 6 0 0 0 10.7 2.2" ' + S + '/>'
               '<path d="M4.3 2.8v3.4h3.4M15.7 17.2v-3.4h-3.4" ' + A + '/>')
# ---- media
I['media'] = ('<rect x="2.5" y="4.5" width="15" height="11" rx="1.5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<path d="M8.5 7.5v5l4-2.5z" fill="{ac}" stroke="{ac}" stroke-width="1.1" stroke-linejoin="round"/>'
              '<path d="M2.5 13h15" ' + S + '/>')
I['dictate'] = ('<rect x="7.5" y="2.5" width="5" height="9" rx="2.5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<path d="M5 9.5a5 5 0 0 0 10 0M10 14.5v3M7.5 17.5h5" ' + A + '/>')
I['pagebreak'] = ('<path d="M5 2.5h10v5H5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M5 12.5h10v5H5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M2.5 10h15" stroke="{ac}" stroke-width="1.3" stroke-dasharray="1.6 1.2"/>')
I['play'] = '<circle cx="10" cy="10" r="7.5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M8.2 6.6v6.8l5.4-3.4z" fill="{ac}" stroke="{ac}" stroke-width="1" stroke-linejoin="round"/>'
