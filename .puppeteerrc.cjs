// Puppeteer downloads Chrome during `npm install`. By default it goes to
// ~/.cache/puppeteer, which Render does not carry from the build step to the
// running service, so the crawl failed with "Could not find Chrome".
// Keeping the cache inside the project makes the build output include it.
const { join } = require("path");

module.exports = {
  cacheDirectory: join(__dirname, ".cache", "puppeteer"),
};
