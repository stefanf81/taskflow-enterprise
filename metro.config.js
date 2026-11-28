const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;

// The repository root is the app: the vendored shared packages (shared/*, npm workspaces linked
// into node_modules/@taskflow) and node_modules are inside the project, so Metro's defaults watch
// and resolve them. There is no web frontend in this tree to keep Metro from crawling.
const config = getDefaultConfig(projectRoot);

const zodLocales = require('./metro/zodLocales');

// Keep zod's unused error-message locales out of the bundle (see metro/zodLocales.js), and bundle
// react-hook-form once: the screens import it as ESM (`import` condition: index.esm.mjs) while
// @hookform/resolvers/zod is CommonJS and requires index.cjs.js, so both builds shipped (~46 KB
// of JS, 3.3% of the release bytecode). Every import of it resolves as a require, like in Jest.
config.resolver.resolveRequest = (context, moduleName, platform) =>
  zodLocales.resolveRequest(
    moduleName === 'react-hook-form' ? { ...context, isESMImport: false } : context,
    moduleName,
    platform,
  );

module.exports = config;
