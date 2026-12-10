const CONNECTOR_VERSION = '1.0';
const FALLBACK_CODE = 'GALP-CONN-10-FB';

const connectorState = {
  system: 'galpConnectorSystem',
  version: CONNECTOR_VERSION,
  mode: 'dev-standby', // згодом можна змінювати на 'ap-node' або 'sta-bridge'
  primaryEndpoint: '/api/connector/status',
  fallbackEndpoint: '/api/connector/fallback',
  fallbackCode: FALLBACK_CODE,
  node: {
    name: 'arduino-uno-q',
    transport: 'wifi-lan',
    connected: false,
  },
  telemetry: {
    tempC: null,
    humidity: null,
    updatedAt: null,
  },
  stats: {
    primaryChecks: 0,
    fallbackChecks: 0,
    lastChannelUsed: null,
  },
};

function getConnectorStatus({ channel = 'primary' } = {}) {
  const now = new Date().toISOString();
  const isFallback = channel === 'fallback';

  if (isFallback) {
    connectorState.stats.fallbackChecks += 1;
    connectorState.stats.lastChannelUsed = 'fallback';
  } else {
    connectorState.stats.primaryChecks += 1;
    connectorState.stats.lastChannelUsed = 'primary';
  }

  return {
    ok: true,
    system: connectorState.system,
    version: connectorState.version,
    mode: connectorState.mode,
    channel: isFallback ? 'fallback' : 'primary',
    fallbackCode: connectorState.fallbackCode,
    status: connectorState.node.connected ? 'connected' : 'dev_ready',
    message: connectorState.node.connected
      ? 'З’єднання з вузлом активне.'
      : isFallback
      ? `Резервний канал активний (код: ${connectorState.fallbackCode}). Натисніть стрілочку нижче щоб перейти далі`
      : 'Сервер знаходиться в розробці, натисніть на стрілочку нище щоб перейти далі',
    node: { ...connectorState.node },
    telemetry: { ...connectorState.telemetry },
    stats: { ...connectorState.stats },
    checkedAt: now,
  };
}

function setConnectorNodeStatus({ connected, mode, tempC, humidity } = {}) {
  if (typeof connected === 'boolean') {
    connectorState.node.connected = connected;
  }

  if (typeof mode === 'string' && mode.trim()) {
    connectorState.mode = mode.trim();
  }

  if (typeof tempC === 'number') {
    connectorState.telemetry.tempC = tempC;
  }

  if (typeof humidity === 'number') {
    connectorState.telemetry.humidity = humidity;
  }

  if (typeof tempC === 'number' || typeof humidity === 'number') {
    connectorState.telemetry.updatedAt = new Date().toISOString();
  }

  return getConnectorStatus({
    channel: connectorState.stats.lastChannelUsed || 'primary',
  });
}

module.exports = {
  CONNECTOR_VERSION,
  FALLBACK_CODE,
  getConnectorStatus,
  setConnectorNodeStatus,
};