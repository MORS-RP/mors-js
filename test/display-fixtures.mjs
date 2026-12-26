// Synthetic markup shared by the Node and Chromium checks.
export const card =
  '<style>.card > .title { color: #c9a; } @keyframes glow { from { opacity: .4 } to { opacity: 1 } }</style>\n<div class="card" style="border: 1px solid #c9a; border-radius: 8px"><span class="title" aria-hidden="true">✦</span>\n<details open><summary>Notes</summary><ol start="2"><li><b>one</b></li></ol></details>\n<svg viewBox="0 0 24 24" width="24" height="24" role="img" aria-label="flame"><defs><linearGradient id="g1" x1="0"\ny1="0" x2="0" y2="1"><stop offset="0" stop-color="#fa0"/><stop offset="1" stop-color="#f40" stop-opacity=".6"/>\n</linearGradient></defs><path d="M12 2 C8 8 16 10 12 22" fill="url(#g1)" stroke="#000" stroke-width="1"/></svg></div>\n> a quote line, *emphasis*, `code` & an ampersand stay as typed'
export const unsafe = [
  '<script>alert(1)</script><img src="x" onerror="alert(1)"><a href="javascript:alert(1)">a</a>',
  '<a href=" JaVa&#x53;cript:alert(1)">b</a><a href="java&#9;script:alert(1)">c</a>',
  '<iframe src="https://example.com"></iframe><object data="x.swf"></object><embed src="x">',
  '<form action="https://example.com"><input name="q"><button>Go</button></form>',
  '<svg><script>alert(1)</script><foreignObject><div onclick="x()">y</div></foreignObject>',
  '<a xlink:href="javascript:alert(1)"><text>z</text></a><set attributeName="href" to="javascript:alert(1)"/>',
  '<use href="https://example.com/s.svg#x"/></svg>',
  '<meta http-equiv="refresh" content="0;url=https://example.com"><base href="https://example.com/">',
  '<link rel="stylesheet" href="https://example.com/x.css">',
  '<style>a{}</style><script>alert(1)</script>',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>',
  '<svg></p><style><a id="</style><img src=1 onerror=alert(1)>"></svg>',
]
