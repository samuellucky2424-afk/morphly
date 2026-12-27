const VIDU_DEFAULT_API_BASE_URL = 'https://api.vidu.com';

export function getViduApiBaseUrl(environment = process.env) {
  const configured = environment.VIDU_API_BASE_URL?.trim() || VIDU_DEFAULT_API_BASE_URL;
  try {
    const url = new URL(configured);
    if (url.protocol !== 'https:' || !['api.vidu.com', 'api.vidu.cn'].includes(url.hostname)
      || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch { return null; }
}
