# MTGD · Commander deck builder

A free web app (GitHub Pages, installable on Android as an app) that:

1. **Builds a Commander deck for a budget.** Pick a commander, a budget in € and a bracket.
   The app reads what thousands of players run with that commander on EDHREC, gets
   Cardmarket prices through Scryfall, and picks the best 99 cards that fit the money,
   keeping enough lands, ramp, card draw, removal and board wipes.
2. **Analyzes any deck.** Paste a Moxfield / Archidekt / Deckstats / TappedOut link or a
   decklist. You get the bracket estimate, mana curve, role counts, combos, popular cards
   you're missing and cards few others play.
3. **Compares two decks.** Side-by-side stats and an *estimated* win chance.

No accounts, no server, no API keys. Everything runs in your browser.

## How the deck is built

* **Candidates**: every card EDHREC lists for the commander (top cards, high synergy,
  creatures, instants, … lands). Each gets a score = share of decks that play it +
  0.8 × EDHREC synergy.
* **Prices**: Scryfall's `eur` price, which is the Cardmarket trend price.
  "Find cheapest printings" checks every printing of each card and switches to the cheapest.
* **Budget fit**: a price penalty λ is raised until the best cards (score − λ × price)
  fit the budget, then leftover money is spent on upgrades. Role quotas are filled first.
* **Bracket**: Game Changers are capped per bracket (1–2: none, 3: three, 4: six, 5: any),
  using Scryfall's `game_changer` flag. The final deck is checked with Commander
  Spellbook's bracket estimator, and two-card combos are flagged in brackets 1–3.
* **Combos**: Commander Spellbook's find-my-combos shows combos in the deck and combos
  that are one card away, with a button to add the missing card.

## About the win-rate estimate

There is no public engine that can play Commander games between two arbitrary decks
reliably (Forge's AI is the closest and is desktop Java). The compare tab rates each deck
0–100 from its bracket, speed (ramp, curve), interaction, card draw, tutors, combos and how
"stock" its card choices are, then turns the difference into a win chance. Use it to
compare, not as a prediction.

## Data sources and tools researched

| Tool | What it gives | Used |
|---|---|---|
| [EDHREC](https://edhrec.com) (`json.edhrec.com/pages/commanders/<slug>.json`) | Inclusion %, synergy, card lists per commander, budget pages | Yes, main source |
| [Scryfall API](https://scryfall.com/docs/api) | Card data, legality, Game Changer flag, Cardmarket € and TCGplayer $ prices, Cardmarket links | Yes |
| [Commander Spellbook](https://commanderspellbook.com) ([API](https://github.com/SpaceCowMedia/commander-spellbook-backend)) | Combos, bracket estimate, decklist import from Moxfield/Archidekt/etc. | Yes |
| [Cardmarket API](https://help.cardmarket.com/en/cardmarket-api) | Live listings | No, not accepting new apps; Scryfall's € price is Cardmarket trend |
| [EDHTop16](https://edhtop16.com) (GraphQL at `/api/graphql`) | cEDH tournament results and conversion rates | Not yet, good for a bracket-5 add-on |
| [MTGJSON](https://mtgjson.com) | Bulk card + price history files | Not needed for the browser app |
| [Moxfield](https://moxfield.com) / [Archidekt](https://archidekt.com) | Decklists | Imported through Commander Spellbook |
| [Forge](https://github.com/Card-Forge/forge) | Rules engine with AI, could simulate games | Possible future desktop add-on |

## Run it

* Online: GitHub Pages for this repository.
* Locally: any static server, e.g. `python3 -m http.server` in this folder, then open
  http://localhost:8000.
* On Android: open the page in Chrome, menu → "Add to Home screen" / "Install app".

## If a data source is blocked (CORS)

Browsers only allow these calls if the site permits it. Scryfall and EDHREC do (tested
December 2026). **Commander Spellbook does not**: it only answers its own website and
`localhost`. So on GitHub Pages, without a proxy:

* building decks, prices, EDHREC stats and pasted decklists work;
* deck **links** (Moxfield, Archidekt, …), combo lookup and Spellbook's combo-based bracket
  check don't. The bracket is then estimated from Game Changers only.

To turn those on (free, about 2 minutes):

1. Sign in at [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages** → **Create** → **Hello World** worker → **Deploy**.
2. **Edit code**, replace everything with `worker/cors-proxy.js`, **Deploy**.
3. In the app, open **Advanced** and paste `https://<your-worker>.<you>.workers.dev/?url=` into **CORS proxy**.

Running it locally (`python3 -m http.server`, then http://localhost:8000) also works without a proxy.

## Bracket estimate

Commander Spellbook's estimator only looks at combos, so the app also applies the Game
Changer rule (1–3 → at least bracket 3, 4+ → at least 4) and shows the higher of the two.
Bracket 1 (theme decks) can't be told from a list, so the lowest answer is 2.

Unofficial fan content, not affiliated with Wizards of the Coast, EDHREC, Scryfall,
Cardmarket or Commander Spellbook.
