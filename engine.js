/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Runs in a hidden extension iframe on chess.com. Takes a FEN, posts back the top lines.

import { Chess } from './vendor/chess.js/chess.js'

const PAGE_ORIGIN = 'https://www.chess.com'
const LINE_COUNT = 3
const SEARCH_DEPTH = 22
const MAX_PLIES_SHOWN = 10

const engine = new Worker('vendor/stockfish/stockfish-19-lite-single.js')

let currentFen = null
let queuedFen = null
let searching = false
let lines = []

// Turn engine moves into numbered SAN.
// ('... b kq - 1 11', ['e6e5', 'g1e2', 'd6d5']) => '11... e5 12. Nge2 d5'
const pvToSan = (fen, uciMoves) => {
  const chess = new Chess(fen)
  const parts = []

  for (const uci of uciMoves.slice(0, MAX_PLIES_SHOWN)) {
    const whiteToMove = chess.turn() === 'w'
    const moveNumber = chess.moveNumber()
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci[4]
    })

    if (whiteToMove) {
      parts.push(`${moveNumber}. ${move.san}`)
    } else if (parts.length === 0) {
      parts.push(`${moveNumber}... ${move.san}`)
    } else {
      parts.push(move.san)
    }
  }

  return parts.join(' ')
}

// Format a score from white's point of view.
// ('cp', -34, black to move) => '+0.34', ('mate', 3, white to move) => '+M3'
const formatScore = (kind, value, blackToMove) => {
  if (blackToMove) value = -value
  const sign = value < 0 ? '-' : '+'

  if (kind === 'mate') {
    return `${sign}M${Math.abs(value)}`
  } else {
    return `${sign}${(Math.abs(value) / 100).toFixed(2)}`
  }
}

// Read one line of a search update.
// 'info depth 12 seldepth 18 multipv 2 score cp 34 nodes 9001 pv e2e4 e7e5'
//   => { depth: 12, rank: 2, score: '+0.34', moves: '1. e4 e5' }
const parseInfo = (text) => {
  const match = text.match(/^info depth (\d+) .*multipv (\d+) score (cp|mate) (-?\d+) (.*)pv (.+)$/)
  if (!match) return null

  // A bound is a score the engine is still narrowing down, not a result
  if (match[5].includes('bound')) return null

  const blackToMove = currentFen.split(' ')[1] === 'b'

  return {
    depth: Number(match[1]),
    rank: Number(match[2]),
    score: formatScore(match[3], Number(match[4]), blackToMove),
    moves: pvToSan(currentFen, match[6].trim().split(' '))
  }
}

// Start a search on a position
const search = (fen) => {
  currentFen = fen
  lines = []
  searching = true
  // Clears the last position's lines, a position with no legal moves never sends any
  parent.postMessage({ source: 'crh-engine', fen, lines }, PAGE_ORIGIN)
  engine.postMessage(`position fen ${fen}`)
  engine.postMessage(`go depth ${SEARCH_DEPTH}`)
}

// Take a new position, letting any running search wind down first
const analyze = (fen) => {
  // Throws on a FEN the engine should never see
  new Chess(fen)

  if (searching) {
    queuedFen = fen
    engine.postMessage('stop')
  } else {
    search(fen)
  }
}

engine.addEventListener('message', (event) => {
  const text = String(event.data)

  if (text === 'readyok') {
    parent.postMessage({ source: 'crh-engine', ready: true }, PAGE_ORIGIN)
  } else if (text.startsWith('bestmove')) {
    searching = false

    if (queuedFen) {
      const fen = queuedFen
      queuedFen = null
      search(fen)
    }
  } else if (text.startsWith('info') && !queuedFen) {
    const info = parseInfo(text)
    if (!info) return

    lines[info.rank - 1] = info
    parent.postMessage({ source: 'crh-engine', fen: currentFen, lines }, PAGE_ORIGIN)
  }
})

window.addEventListener('message', (event) => {
  if (event.origin !== PAGE_ORIGIN) return
  if (!event.data || typeof event.data.fen !== 'string') return

  analyze(event.data.fen)
})

engine.postMessage('uci')
engine.postMessage(`setoption name MultiPV value ${LINE_COUNT}`)
engine.postMessage('isready')
