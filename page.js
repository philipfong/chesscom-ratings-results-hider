/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Runs in the page's own world, the only place the board's game object is reachable.

let game = null
let lastFen = null

// Tell the content script the position on the board, once per change
const postFen = () => {
  const fen = game.getFEN()
  if (fen === lastFen) return

  lastFen = fen
  window.postMessage({ source: 'crh-page', fen }, location.origin)
}

// Stop following the board
const unwatchBoard = () => {
  if (!game) return

  game.off({ type: 'all', handler: postFen })
  game = null
}

// Follow the board and report where it is now
const watchBoard = () => {
  const board = document.querySelector('wc-chess-board')
  if (!board || !board.game) return

  if (game !== board.game) {
    unwatchBoard()
    game = board.game
    game.onAll(postFen)
  }

  lastFen = null
  postFen()
}

window.addEventListener('message', (event) => {
  if (event.source !== window) return
  if (!event.data || event.data.source !== 'crh-content') return

  if (event.data.command === 'watch') {
    watchBoard()
  } else {
    unwatchBoard()
  }
})
