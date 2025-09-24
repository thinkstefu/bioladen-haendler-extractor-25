FROM apify/actor-node-playwright-chrome:latest
COPY package.json package-lock.json* ./
RUN npm install --omit=dev || (echo "No lockfile, continuing...") && npm install --omit=dev
COPY . ./
CMD ["npm","start"]
