import { Tokenizer, TokenizerMode, foreignContent, Token } from 'parse5'

const names = (list: string) => new Set(list.split(/\s+/))
const html = names(
  'a abbr article aside b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em ' +
    'figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q rp rt ruby ' +
    's samp section small span strong style sub summary sup table tbody td tfoot th thead time tr u ul var wbr',
)
const svg = names(
  'svg a style g defs symbol use path circle ellipse line polyline polygon rect text tspan title desc ' +
    'linearGradient radialGradient stop clipPath mask pattern filter feBlend feColorMatrix feComponentTransfer ' +
    'feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood ' +
    'feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset ' +
    'fePointLight feSpecularLighting feSpotLight feTile feTurbulence',
)
const globalAttrs = names('class id style title lang dir role tabindex hidden')
const htmlAttrs = new Map([
  ['a', names('href')],
  ['img', names('src alt width height')],
  ['details', names('open')],
  ['ol', names('start reversed type')],
  ['li', names('value')],
  ['col', names('span')],
  ['colgroup', names('span')],
  ['td', names('colspan rowspan headers')],
  ['th', names('colspan rowspan headers scope abbr')],
  ['time', names('datetime')],
])
const svgAttrs = names(
  'viewBox preserveAspectRatio width height x y x1 y1 x2 y2 dx dy cx cy r rx ry fx fy fr d points ' +
    'pathLength transform fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin ' +
    'stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity opacity color color-interpolation ' +
    'color-interpolation-filters clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits filter ' +
    'gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity patternUnits patternContentUnits ' +
    'patternTransform font-size font-weight font-style font-family text-anchor dominant-baseline textLength ' +
    'lengthAdjust letter-spacing rotate visibility display vector-effect shape-rendering paint-order href xlink:href ' +
    'filterUnits primitiveUnits in in2 result mode type values tableValues slope intercept amplitude exponent ' +
    'operator k1 k2 k3 k4 order kernelMatrix divisor bias targetX targetY edgeMode kernelUnitLength preserveAlpha ' +
    'surfaceScale diffuseConstant specularConstant specularExponent lighting-color scale xChannelSelector ' +
    'yChannelSelector azimuth elevation stdDeviation flood-color flood-opacity radius z pointsAtX pointsAtY ' +
    'pointsAtZ limitingConeAngle baseFrequency numOctaves seed stitchTiles',
)
const suppress = names(
  'script iframe frameset object noembed noframes noscript template textarea select foreignobject',
)
const omit = names(
  'frame embed input form button fieldset label option meta base link set animate animatemotion animatetransform',
)
const raw = names('style iframe noembed noframes noscript')

function url(value: string, local: boolean, image: boolean) {
  // Attribute character references have already been decoded by the tokenizer.
  const clean = value.replace(/[\s\p{Cc}]/gu, '')
  if (local) return /^#[^#]+$/.test(clean) ? clean : null
  if (!/^[^/?#]*:/.test(clean) || /^(?:https?|mailto):/i.test(clean)) return clean
  if (image && /^data:image\/[a-z\d.+-]+[;,]/i.test(clean)) return clean
  return null
}

function attributes(tag: Token.TagToken, foreign: boolean) {
  const allowed = foreign ? svgAttrs : htmlAttrs.get(tag.tagName)
  let result = ''
  for (const attr of tag.attrs) {
    const { name } = attr
    if (!allowed?.has(name) && !globalAttrs.has(name) && !/^(?:aria|data)-[a-z0-9_.:-]+$/.test(name))
      continue
    let value: string | null = attr.value
    if (name === 'href' || name === 'src' || name === 'xlink:href') {
      value = url(value, foreign, tag.tagName === 'img' && name === 'src')
      if (value === null) continue
    }
    const quoted = value
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('\r', '&#13;')
    result += ' ' + name + '="' + quoted + '"'
  }
  return result
}

// Use source spans between tokens, not decoded character tokens or a DOM serializer.
// Markdown, entity spelling, line endings and unknown model tags must survive.
export function displayFragment(text: string): string {
  if (!text.includes('<')) return text
  const out: string[] = []
  const hidden: string[] = []
  let offset = 0,
    svgDepth = 0,
    style = false

  function take(token: Token.Token) {
    const { startOffset, endOffset } = token.location!
    if (!hidden.length) {
      const content = text.slice(offset, startOffset)
      // A literal '<' in SVG can start a node. Also neutralise an unfinished
      // raw end tag at EOF before adding our own closing tag.
      const rawCSS = style && !svgDepth && token.type !== Token.TokenType.EOF
      out.push(rawCSS ? content : content.replaceAll('<', '&lt;'))
    }
    offset = endOffset
    return text.slice(startOffset, endOffset)
  }

  function tag(token: Token.TagToken) {
    const source = take(token)
    const name = token.tagName
    const end = token.type === Token.TokenType.END_TAG
    const foreign = svgDepth > 0 || name === 'svg'
    const single = foreign && token.selfClosing && !end
    if (!end && !single) {
      if (name === 'script') tokenizer.state = TokenizerMode.SCRIPT_DATA
      else if (name === 'textarea') tokenizer.state = TokenizerMode.RCDATA
      else if (raw.has(name)) tokenizer.state = TokenizerMode.RAWTEXT
    }
    if (suppress.has(name)) {
      if (!end && !single) hidden.push(name)
      if (end && hidden.at(-1) === name) hidden.pop()
      return
    }
    if (hidden.length || omit.has(name)) return
    if (foreign) {
      foreignContent.adjustTokenSVGTagName(token)
      // This newer filter primitive is absent from parse5's SVG name table.
      if (name === 'fedropshadow') token.tagName = 'feDropShadow'
      foreignContent.adjustTokenSVGAttrs(token)
    }
    if (!(foreign ? svg : html).has(token.tagName)) {
      out.push(source.replaceAll('<', '&lt;'))
      return
    }
    if (name === 'svg' && !single) {
      svgDepth = Math.max(0, svgDepth + (end ? -1 : 1))
      tokenizer.inForeignNode = svgDepth > 0
    }
    if (name === 'style') style = !end && !single
    if (end) out.push('</' + token.tagName + '>')
    else out.push('<' + token.tagName + attributes(token, foreign) + (single ? '/>' : '>'))
  }

  const tokenizer = new Tokenizer(
    { sourceCodeLocationInfo: true },
    {
      onStartTag: tag,
      onEndTag: tag,
      onComment: take,
      onDoctype: take,
      onCharacter() {},
      onNullCharacter() {},
      onWhitespaceCharacter() {},
      onEof: take,
    },
  )
  tokenizer.write(text, true)
  if (style) out.push('</style>')
  return out.join('')
}
