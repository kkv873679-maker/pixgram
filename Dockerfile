FROM node:22-alpine

WORKDIR /app
COPY . .

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV PIXGRAM_DATA_DIR=/app/data
ENV PIXGRAM_UPLOAD_DIR=/app/uploads

EXPOSE 3000
CMD ["node", "server.js"]
