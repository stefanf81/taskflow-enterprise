import { registerRootComponent } from 'expo';

import App from './App';

// Entry point for the Metro bundler. `expo/AppEntry.js` imports `../../App` relative to its own
// location, which breaks whenever npm nests expo; an explicit entry does not depend on the layout.
registerRootComponent(App);
