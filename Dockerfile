FROM node:24-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

EXPOSE 8888

CMD ["sh", "-c", "npm run build && npx netlify dev --offline --internal-disable-edge-functions --no-open --skip-gitignore --dir dist --functions netlify/functions --port 8888"]
