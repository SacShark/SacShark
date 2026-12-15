// 菜单行小组件示例：当地天气 + 体感温度 + 湿度。
// 想加新的小组件，照着这个文件写一个新的 .js 放在同一个文件夹，保存就生效（不用重启）。
//
// 一个小组件 = 导出一个对象：
//   id        唯一的名字（也用来存它自己的设置）
//   name      给人看的名字（字符串，或 ['中文', 'English']）
//   every     多少秒刷新一次（最少 30）
//   run(ctx)  返回要在菜单行里显示的内容（返回 null 就不显示）：
//               { icon, text, sub, detail, priority, tone, progress, link, frame, autoGeo, actions: [{ label, act, input, value, geo, stay, on, frame }] }
//               frame：点开的小卡片里嵌一个网页（这里是云图）；页面一打开就在后台先加载好，点开马上能看
//               action 带 geo:true 时，页面先拿到设备的位置 { lat, lon }，再当 value 传给 action
//               stay:true 点了以后小卡片不关；on:true 这个按钮显示成选中；frame 点了马上换成这个网页（不用等服务端）
//               autoGeo：页面打开时自动拿一次位置（每个浏览器只问一次），交给这个 act
//               priority 越大越靠前；等确认是 100、在干活 60、刚做完 50，天气这种常驻信息用 10 左右
//   action(act, value, ctx)  用户点了 actions 里的按钮时调用（input 不为空时 value 是用户填的字），返回一句提示
// ctx 里有：store.get() / store.set(对象)  存取这个小组件自己的设置；fetch(url)  带超时的 fetch，没连上会自动再试一次；log(文字)
//   cn：这台电脑是不是在国内直接上网（访问国外服务会慢，可以提示用户多等一会儿）
//   lang：界面语言 'zh' / 'en'；tr('中文', 'English')：按界面语言取文字（给人看的字都这样写，英文用户也能看懂）
//
// 天气数据来自 Open-Meteo（https://open-meteo.com）；卫星云图和雷达动画是自带的 /cloudmap 页面
// （图来自 NASA GIBS 和 RainViewer），云量预报来自 Windy（https://www.windy.com）。都免费、不用注册、不用 Key。
// 位置只留到小数点后两位（约 1 公里），看天气够了。

// 天气代码 → [图标, 中文, English]
const WMO = {
  0: ['☀️', '晴', 'Clear'], 1: ['🌤', '大致晴朗', 'Mostly clear'], 2: ['⛅', '多云', 'Partly cloudy'], 3: ['☁️', '阴', 'Overcast'],
  45: ['🌫', '雾', 'Fog'], 48: ['🌫', '雾凇', 'Freezing fog'],
  51: ['🌦', '小毛毛雨', 'Light drizzle'], 53: ['🌦', '毛毛雨', 'Drizzle'], 55: ['🌧', '大毛毛雨', 'Heavy drizzle'], 56: ['🌧', '冻毛毛雨', 'Freezing drizzle'], 57: ['🌧', '冻毛毛雨', 'Freezing drizzle'],
  61: ['🌦', '小雨', 'Light rain'], 63: ['🌧', '中雨', 'Rain'], 65: ['🌧', '大雨', 'Heavy rain'], 66: ['🌧', '冻雨', 'Freezing rain'], 67: ['🌧', '冻雨', 'Freezing rain'],
  71: ['🌨', '小雪', 'Light snow'], 73: ['🌨', '中雪', 'Snow'], 75: ['❄️', '大雪', 'Heavy snow'], 77: ['🌨', '雪粒', 'Snow grains'],
  80: ['🌦', '阵雨', 'Showers'], 81: ['🌧', '阵雨', 'Showers'], 82: ['⛈', '强阵雨', 'Heavy showers'], 85: ['🌨', '阵雪', 'Snow showers'], 86: ['❄️', '强阵雪', 'Heavy snow showers'],
  95: ['⛈', '雷雨', 'Thunderstorm'], 96: ['⛈', '雷雨冰雹', 'Thunderstorm with hail'], 99: ['⛈', '强雷雨冰雹', 'Severe thunderstorm with hail'],
};

// 用户还没设位置时先显示斐济（苏瓦）的天气；页面会自动问一次设备位置，也可以点开换
const DEFAULT_CITY = { name: ['斐济', 'Fiji'], lat: -18.14, lon: 178.44, isDefault: true };
const MAPS = { satellite: ['卫星云图', 'Satellite'], radar: ['雷达', 'Radar'], clouds: ['云量预报', 'Cloud forecast'] };
// 老版本 ctx 里没有 tr：当中文
const trOf = ctx => ctx.tr || ((zh) => zh);
const r2 = x => Math.round(Number(x) * 100) / 100;
const windy = (c, ov, lang) => `https://embed.windy.com/embed2.html?lang=${lang === 'en' ? 'en' : 'zh'}&lat=${c.lat}&lon=${c.lon}&detailLat=${c.lat}&detailLon=${c.lon}&zoom=${ov === 'radar' ? 8 : 6}`
  + `&level=surface&overlay=${ov}&product=ecmwf&menu=&message=true&marker=true&calendar=now&pressure=&type=map&location=coordinates&detail=&metricWind=km%2Fh&metricTemp=%C2%B0C&radarRange=-1`;
// 卫星云图、雷达：最近 2 小时的动画循环播放；云量预报用 Windy
// Windy 不带 lang 就按浏览器语言显示；带上界面语言，地名和日期跟着界面走
const frameOf = (c, ov, lang) => ov === 'clouds' ? windy(c, 'clouds', lang) : `/cloudmap?lat=${c.lat}&lon=${c.lon}&mode=${ov === 'radar' ? 'radar' : 'sat'}`;

export default {
  id: 'weather',
  name: ['天气', 'Weather'],   // 也可以只写一个字符串
  every: 600,

  async run(ctx) {
    const { store, fetch } = ctx, tr = trOf(ctx);
    const saved = store.get();
    const city = saved.lat == null ? { ...DEFAULT_CITY, name: tr(...DEFAULT_CITY.name) }
      : saved.geo && (!saved.name || saved.name === '我的位置') ? { ...saved, name: tr('我的位置', 'My location') } : saved;
    const ov = MAPS[saved.map] ? saved.map : 'satellite';
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lon}`
      + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day&timezone=auto';
    const now = (await (await fetch(url)).json()).current;
    const [icon, zh, en] = WMO[now.weather_code] || ['🌡', '天气', 'Weather'];
    const desc = tr(zh, en);
    return {
      icon: now.is_day === 0 && icon === '☀️' ? '🌙' : icon,
      text: `${city.name} ${Math.round(now.temperature_2m)}°`,
      sub: tr(`体感 ${Math.round(now.apparent_temperature)}° · 湿度 ${now.relative_humidity_2m}%`, `Feels like ${Math.round(now.apparent_temperature)}° · Humidity ${now.relative_humidity_2m}%`),
      detail: tr(`${desc} · ${city.name} · 当地时间 ${now.time.slice(11, 16)} 更新${city.isDefault ? '（未设置位置，暂时显示斐济天气）' : ''}${ctx.cn ? '。国内加载云图较慢，请多等一会儿，加载好会自动显示' : ''}`,
        `${desc} · ${city.name} · updated ${now.time.slice(11, 16)} local time${city.isDefault ? ' (location not set, showing Fiji)' : ''}${ctx.cn ? '. The cloud map loads slowly from mainland China. It will appear once loaded' : ''}`),
      priority: 10,
      frame: frameOf(city, ov, ctx.lang),
      ...(city.isDefault ? { autoGeo: 'here' } : {}),
      actions: [
        ...Object.entries(MAPS).map(([k, n]) => ({ label: tr(...n), act: 'map', value: k, on: k === ov, stay: true, frame: frameOf(city, k, ctx.lang) })),
        { label: tr('📍 使用当前位置', '📍 Use current location'), act: 'here', geo: true, stay: true },
        { label: tr('按城市', 'By city'), act: 'city', input: tr('城市名称，例如 上海、北京、Tokyo', 'City name, e.g. London, New York, Tokyo'), stay: true },
      ],
    };
  },

  async action(act, value, ctx) {
    const { store, fetch } = ctx, tr = trOf(ctx);
    if (act === 'map') { if (MAPS[value]) store.set({ ...store.get(), map: value }); return ''; }
    if (act === 'here') {
      const lat = r2(value?.lat), lon = r2(value?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error(tr('无法获取位置', "Couldn't get your location"));
      store.set({ ...store.get(), name: '', found: '', country: '', lat, lon, geo: true }); // 名字空着：显示时按语言写"我的位置"
      return tr(`天气已切换到当前位置（${lat}, ${lon}）`, `Weather now shows your current location (${lat}, ${lon}).`);
    }
    if (act !== 'city') return '';
    const q = String(value || '').trim();
    if (!q) throw new Error(tr('请输入城市名称', 'Enter a city name'));
    const r = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=5&language=${ctx.lang === 'en' ? 'en' : 'zh'}&name=${encodeURIComponent(q)}`, { tries: 3 })).json();
    const list = r.results || [];
    if (!list.length) throw new Error(tr(`未找到「${q}」，请尝试其他写法（支持中文或英文）`, `Couldn't find "${q}". Try a different spelling.`));
    const best = [...list].sort((a, b) => (b.population || 0) - (a.population || 0))[0]; // 同名的取人口最多的那个
    store.set({ ...store.get(), name: q, found: best.name, country: best.country || '', lat: best.latitude, lon: best.longitude, geo: false }); // 显示用户自己写的名字
    return tr(`天气已切换到 ${best.name}${best.country ? `（${best.country}）` : ''}`, `Weather now shows ${best.name}${best.country ? `, ${best.country}` : ''}.`);
  },
};
