FROM node:20-alpine
WORKDIR /app
# No dependencies: standard library only.
COPY server.js player.html ./
ENV PORT=8099
EXPOSE 8099
USER node
CMD ["node", "server.js"]
