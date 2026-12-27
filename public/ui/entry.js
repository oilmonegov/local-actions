// The parts of UI SDK that the screen uses. "npm run ui" makes ui.js and ui.css from them, so that nobody else has to build.
import '@ui-sdk/web/combobox';
import '@ui-sdk/web/progress';
import '@ui-sdk/web/segmented-control';
import '@ui-sdk/web/select';
import '@ui-sdk/web/slider';
import '@ui-sdk/web/switch';
import '@ui-sdk/web/toast';
import '@ui-sdk/web/waterfall';

export { createToaster } from '@ui-sdk/web';
