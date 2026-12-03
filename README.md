# Chess recap

Enter a chess.com username and get a recap of the last 25 games:

- Highest-rated player you beat
- Your most accurate game
- Brilliant moves
- Fastest checkmate

Everything runs in the browser. Games come from the public chess.com API, and the analysis uses Stockfish (WebAssembly-free build, `stockfish.js` 10) in Web Workers. Results are cached in `localStorage`, so reloading is instant.

## Run locally
Browsers block workers on `file://`, so serve the folder:

    npx serve .
    # or: python3 -m http.server 8000

## Host the engine yourself (recommended)
By default the engine loads from a CDN. For the most reliable deploy, download
`https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js`
and save it as `engine/stockfish.js`. The app tries that file first.

## Deploy on Vercel
Push the folder to GitHub, import the repo on vercel.com, set Framework Preset to **Other**, leave build settings empty, and deploy.

You can link straight to a recap with `?user=USERNAME`.

## How it works
- Accuracy: each of your moves is scored by how much win probability it cost, using the Lichess curve. The game score is the mean.
- Brilliant: a non-pawn move that is (nearly) the engine's choice, is played when you are not already crushing or lost, and gives up at least 2 points of material after best captures.
- The first 6 plies are skipped, and games stop being analysed once they are long decided. This keeps 25 games feasible in a browser.
