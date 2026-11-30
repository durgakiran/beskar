# Landing site

Plain HTML, CSS, and JavaScript. No dependency installation or build step. Edit files in `public/` and deploy that directory to any static web host.

Local preview from the repository root:

```sh
python3 -m http.server 3001 --directory landing-site/public
```

Open http://localhost:3001. The landing site is deployed separately from Docker Compose. To serve the same files with a standalone Nginx container:

```sh
docker build -f docker/app/launchsite/Dockerfile -t teddox-landing .
docker run --rm -p 3001:3001 teddox-landing
```

The page introduces two products with separate entry points. Teddox links to registration and sign-in for the team workspace at `app.teddox.com`. Rabbit Board opens the standalone whiteboard at `explain.teddox.com`, where visitors can draw as guests before signing in. The Rabbit Board pricing section reflects the current Free, Basic, and Pro plan features. Paid Rabbit Board prices and Teddox workspace pricing can be added once confirmed.

The Teddox workspace tour uses keyboard-selectable product screenshots. Each product section includes its own pricing. The Rabbit Board workshop and lesson images are screenshots of sample boards rendered in the Rabbit Board app.

SEO metadata and structured data live in `index.html`; update `sitemap.xml` and `robots.txt` when adding pages or changing the canonical domain. Images and fonts are served locally.
