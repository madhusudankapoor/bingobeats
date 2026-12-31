# BingoBeats

**Hear it. Mark it. Shout BINGO!**

BingoBeats is a music bingo party game. The host plays songs, players mark the songs they recognise on their phones, and the app checks every BINGO.

## How it works

1. The **host** opens the site, taps **Host a game** and gets a 4-letter **party code**, a join link and a QR code.
2. **Players** open the link (or type the party code) and enter their name. Each player gets a different card with 9 songs, a 2027 fortune and a lucky number.
3. The host plays the songs in any order and taps each song on the host screen when it plays.
4. Players tap a song on their card when they hear it. Players never see the host's list, so they have to know the song.
5. There are three prizes. Three in a row (row, column or diagonal) lights up **LINE!**. All four corner squares light up **CORNERS!**. All nine light up **FULL HOUSE!**. The app only accepts a claim if those songs were really played, then announces the winner on every screen.

The host can start a new round at any time. Everyone gets a fresh card.

## Run it on your computer

Needs Node.js 18 or newer. There are no dependencies to install.

```bash
node server.js
```

Then open http://localhost:3000

## Deploy on Render

Create a **Web Service** from this repository with these settings:

| Setting | Value |
| --- | --- |
| Runtime | Node |
| Build command | `npm install` |
| Start command | `node server.js` |
| Health check path | `/healthz` |
| Plan | Free is enough for a party |

`render.yaml` has the same settings if you prefer a Blueprint.

Good to know on the free plan:

- The service sleeps after about 15 minutes with no visitors. The first visit after that takes up to a minute. Open the site a few minutes before the party.
- Games live in memory. A redeploy or restart ends the games in progress, so do not push changes during the party.

## Change the songs

- For one game: the host can edit the song list on the setup screen, one song per line as `Title - Artist`.
- For every new game: edit `songs.json`.

Fortunes are in `fortunes.json`.

## Files

| File | What it is |
| --- | --- |
| `server.js` | The whole server: game state and a small JSON API |
| `index.html` | The whole front end: home, host screen and player card |
| `songs.json` | Default song list |
| `fortunes.json` | Fortune lines for the cards |
| `render.yaml` | Render settings |
