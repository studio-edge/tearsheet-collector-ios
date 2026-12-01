import { registerRootComponent } from 'expo';

import App from './App';
// Background work: the BGTask drain, and the run of the chain when iOS starts the app in the background.
import './src/background/bootstrap';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
