/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const SELECTOR_GROUPS = {
  ratings: [
    '.cc-user-rating-boldest', // Appears in game lists on main profile pages
    '.cc-user-rating-default',
    '.cc-user-rating-white', // Appears in-game next to each player's names
    '.game-over-message-component',
    '.game-over-stat-card-component',
    '.game-history-user-tagline-rating-diff',
    '.game-start-message-component',
    '.rating-score-component',
    '.user-popover-divider',
    '.user-rating-component', // Appears within popover upon clicking user name
    '.notification-item-container h4.cc-text-small', // Appears in Live Challenges 'Play' popover
    '.seeking-tagline-rating', // Appears as a rating range displayed while searching for opponent
    '.rating-range-select-rating', // Appears when creating a custom challenge
    '#leaderboard-stats', // Appears on leaderboard pages
    '.activity-feed-rating-row-rating' // Rating that appears in the cards of the activity feed
  ],
  results: [
    '.archive-games-result-wrapper',
    '.archived-games-result-wrapper',
    '.game-result-icon', // Result list column green or red square
    '.game-result-score', // Result list column (appears as 0 or 1 usually)
    '.game-session-card-badges' // Hides the W/L/D results in the cards of the activity feed
  ],
  stats: [
    '.overview-main-stats-badges', // Ratings line charts that appear on main profile page
    '.overview-stats-component', // Ratings line charts that appear on opponent profile pages
    '#profile-main .stats-layout-content', // Stats in game type breakdowns (Rapid, Blitz, etc.)
    '.stat-item-stats-section', // Ratings that appear in stats table on main home page
    '.all-stats-table', // Main stats table
    '.advanced-stats-report-card-ratingGroup', // Advanced stats that can appear post game
    '.stats-advanced-table', // Advanced stats appear separately on mobile layout
    '.stats-mobile-content' // Stats content that appear on mobile layout
  ]
}

const DEFAULT_SETTINGS = {
  hideRatings: true,
  hideResults: true,
  hideStats: true,
  showEngineLines: true
}

let currentSelectors = []
let styleEl = null
let hideRatingsEnabled = DEFAULT_SETTINGS.hideRatings
let hideResultsEnabled = DEFAULT_SETTINGS.hideResults

// Keep phone awake while using chess.com
const isFirefoxAndroid =
  navigator.userAgent.includes('Firefox/') && navigator.userAgent.includes('Android')

let wakeLock = null
let wakeLockPending = false

const requestWakeLock = async () => {
  if (!isFirefoxAndroid) return
  if (wakeLock || wakeLockPending) return
  if (document.visibilityState !== 'visible') return

  wakeLockPending = true

  try {
    wakeLock = await navigator.wakeLock.request('screen')
    // The browser drops the lock on its own when the tab is hidden.
    wakeLock.addEventListener('release', () => {
      wakeLock = null
    })
  } catch (error) {
    // Refused by the browser, typically due to low battery. Swallow the error as there is little we can do.
  }

  wakeLockPending = false
}

const releaseWakeLock = () => {
  if (!wakeLock) return

  wakeLock.release().catch(() => {})
  wakeLock = null
}

// The post-game 'Analysis' switch, and the block our lines go under
const ANALYSIS_TOGGLE = '#evaluationSettings'
const ANALYSIS_ANCHOR = '.evaluation-settings-component'
const ENGINE_ORIGIN = new URL(chrome.runtime.getURL('')).origin
const SVG_NS = 'http://www.w3.org/2000/svg'

const ANALYSIS_CSS = `
.crh-best-move-arrow {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  color: rgb(159, 207, 63);
  opacity: 0.64;
  pointer-events: none;
}
wc-chess-board.flipped > .crh-best-move-arrow { transform: rotate(180deg); }
.crh-analysis-lines {
  border-bottom: var(--border-1) solid var(--color-border-default);
  color: var(--color-text-default);
  font-size: 13px;
  line-height: 1.43;
  padding: 6px 16px;
}
.crh-analysis-lines:empty { display: none; }
.crh-analysis-line { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.crh-analysis-score { display: inline-block; min-width: 48px; font-weight: 600; }
`

let showEngineLinesEnabled = DEFAULT_SETTINGS.showEngineLines
let analysisPanel = null
let engineFrame = null
let analysisFen = null
let arrowLayer = null

// Bolded outline marking a win on the white/black square icon. It shares an
// element with the color icon, so display:none would hide the icon too.
// Removing just this class leaves the other classes on the element intact.
const WON_CLASS = 'game-history-user-tagline-won'

const buildSelectorList = (settings) => {
  const selectors = []

  if (settings.hideRatings) selectors.push(...SELECTOR_GROUPS.ratings)
  if (settings.hideResults) selectors.push(...SELECTOR_GROUPS.results)
  if (settings.hideStats) selectors.push(...SELECTOR_GROUPS.stats)

  return selectors
}

const applySettings = (settings) => {
  hideRatingsEnabled = settings.hideRatings
  hideResultsEnabled = settings.hideResults
  showEngineLinesEnabled = settings.showEngineLines
  currentSelectors = buildSelectorList(settings)

  const css =
    currentSelectors.map((sel) => `${sel} { display: none !important; }`).join('\n') +
    ANALYSIS_CSS

  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.textContent = css
    document.documentElement.appendChild(styleEl)
  } else {
    styleEl.textContent = css
  }
}

// Hide rating-change messages: the 2nd <p> in a message body when it contains "=>"
// (e.g. "Rapid: 1240 + 9 => 1249"). Text-content matching isn't possible in CSS.
const hideRatingChangeMessages = () => {
  if (!hideRatingsEnabled) return

  document.querySelectorAll('.message-conversation-item-body').forEach((body) => {
    const second = body.querySelectorAll('p')[1]
    if (second && second.textContent.includes('=>')) {
      second.style.display = 'none'
    }
  })
}

const stripWonHighlights = () => {
  if (!hideResultsEnabled) return

  document.querySelectorAll('.' + WON_CLASS).forEach((el) => {
    el.classList.remove(WON_CLASS)
  })
}

// Centre of a square in board units, with a8's corner at 0,0. 'e2' => [4.5, 6.5]
const squareCenter = (square) => [square.charCodeAt(0) - 96.5, 8.5 - Number(square[1])]

// Take the arrow off the board
const clearArrow = () => {
  if (arrowLayer) arrowLayer.remove()
  arrowLayer = null
}

// Draw one arrow on the board for an engine move such as 'g1f3'
const renderArrow = (move) => {
  clearArrow()

  const board = document.querySelector('wc-chess-board')
  if (!board) return

  const [startX, startY] = squareCenter(move.slice(0, 2))
  const [endX, endY] = squareCenter(move.slice(2, 4))

  // A knight's arrow runs along the long leg, then turns, like chess.com's own
  let bendX = startX
  let bendY = startY
  const isKnightMove = Math.abs((endX - startX) * (endY - startY)) === 2
  if (isKnightMove && Math.abs(endX - startX) === 2) {
    bendX = endX
  } else if (isKnightMove) {
    bendY = endY
  }

  // Unit vector of the last leg, which the head points along
  const legLength = Math.hypot(endX - bendX, endY - bendY)
  const unitX = (endX - bendX) / legLength
  const unitY = (endY - bendY) / legLength
  const baseX = endX - 0.45 * unitX
  const baseY = endY - 0.45 * unitY

  const shaft = document.createElementNS(SVG_NS, 'path')
  shaft.setAttribute('d', `M ${startX} ${startY} L ${bendX} ${bendY} L ${baseX} ${baseY}`)
  shaft.setAttribute('fill', 'none')
  shaft.setAttribute('stroke', 'currentColor')
  shaft.setAttribute('stroke-width', '0.2')
  shaft.setAttribute('stroke-linejoin', 'round')

  const head = document.createElementNS(SVG_NS, 'path')
  head.setAttribute(
    'd',
    `M ${endX} ${endY} L ${baseX - 0.28 * unitY} ${baseY + 0.28 * unitX} L ${baseX + 0.28 * unitY} ${baseY - 0.28 * unitX} Z`
  )
  head.setAttribute('fill', 'currentColor')

  // The viewBox makes one unit one square, so the arrow scales with the board
  arrowLayer = document.createElementNS(SVG_NS, 'svg')
  arrowLayer.classList.add('crh-best-move-arrow')
  arrowLayer.setAttribute('viewBox', '0 0 8 8')
  arrowLayer.setAttribute('aria-hidden', 'true')
  arrowLayer.append(shaft, head)
  board.append(arrowLayer)
}

// Add the lines panel and its hidden engine frame under the Analysis switch
const startAnalysis = (anchor) => {
  analysisPanel = document.createElement('div')
  analysisPanel.className = 'crh-analysis-lines'

  engineFrame = document.createElement('iframe')
  engineFrame.src = chrome.runtime.getURL('engine.html')
  engineFrame.style.display = 'none'

  anchor.after(analysisPanel, engineFrame)
}

// Remove the panel and the engine with it
const stopAnalysis = () => {
  window.postMessage({ source: 'crh-content', command: 'unwatch' }, location.origin)
  clearArrow()
  analysisFen = null
  analysisPanel.remove()
  engineFrame.remove()
  analysisPanel = null
  engineFrame = null
}

// Start or stop the engine lines to match the Analysis switch
const syncAnalysis = () => {
  const toggle = document.querySelector(ANALYSIS_TOGGLE)
  const wanted = showEngineLinesEnabled && toggle !== null && toggle.checked
  const running = analysisPanel !== null && analysisPanel.isConnected

  if (wanted && !running) {
    if (analysisPanel) stopAnalysis()
    startAnalysis(toggle.closest(ANALYSIS_ANCHOR))
  } else if (!wanted && analysisPanel) {
    stopAnalysis()
  }
}

// Draw the engine's lines, best first, and an arrow for the best move
const renderLines = (lines) => {
  const rows = lines.filter(Boolean).map((line) => {
    const row = document.createElement('div')
    row.className = 'crh-analysis-line'

    const score = document.createElement('span')
    score.className = 'crh-analysis-score'
    score.textContent = line.score

    row.append(score, line.moves)
    return row
  })

  analysisPanel.replaceChildren(...rows)

  if (lines[0]) {
    renderArrow(lines[0].firstMove)
  } else {
    clearArrow()
  }
}

// Relay positions from the page to the engine, and lines from the engine to the panel
const onMessage = (event) => {
  if (!analysisPanel || !event.data) return

  if (event.origin === ENGINE_ORIGIN && event.data.source === 'crh-engine') {
    if (event.data.ready) {
      window.postMessage({ source: 'crh-content', command: 'watch' }, location.origin)
    } else if (event.data.fen === analysisFen) {
      renderLines(event.data.lines)
    }
  } else if (event.source === window && event.data.source === 'crh-page') {
    // Lines still in flight for the last position no longer match and are dropped above
    analysisFen = event.data.fen
    renderLines([])
    engineFrame.contentWindow.postMessage({ fen: analysisFen }, ENGINE_ORIGIN)
  }
}

const onMutation = () => {
  hideRatingChangeMessages()
  stripWonHighlights()
  syncAnalysis()
}

const init = () => {
  // 1) Apply defaults immediately to avoid flash (hide everything)
  applySettings(DEFAULT_SETTINGS)

  // 2) Then load real settings (may relax hiding if user disabled things)
  if (chrome?.storage?.sync) {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (settings) => {
      applySettings(settings)
    })
  }

  // 3) Run the JS-side hiding now and as new nodes arrive
  onMutation()
  new MutationObserver(onMutation).observe(document.documentElement, {
    childList: true,
    subtree: true
  })

  // 4) Flipping the Analysis switch changes no DOM, so listen for it directly
  document.addEventListener('change', syncAnalysis)
  window.addEventListener('message', onMessage)

  // 5) A wake lock only survives while the tab is visible, so retake it
  requestWakeLock()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      requestWakeLock()
    } else {
      releaseWakeLock()
    }
  })
}

init()
