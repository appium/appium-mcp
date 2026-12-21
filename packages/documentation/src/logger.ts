import {logger} from '@appium/support';

const log: ReturnType<typeof logger.getLogger> = logger.getLogger('appium-mcp-documentation');

export default log;
export {log};
