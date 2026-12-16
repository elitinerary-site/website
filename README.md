# Elitinerary website

Static site for elitinerary.com, served by GitHub Pages from the `main` branch.

- `index.html`: home page (story, pricing, savings calculator, house rules, FAQ)
- `privacy.html`: privacy notice
- `planner.html`: members-only trip planner (talks to the API in `planner-api/`)
- `planner-api/`: Cloudflare Worker with the trip planner agent; see its README to deploy
- `assets/`: logo, favicon, hero image, and the live savings calculator (`savings-calculator.js` / `.css`)
- `CNAME`: custom domain for GitHub Pages
