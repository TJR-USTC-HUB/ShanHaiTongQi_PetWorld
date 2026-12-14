/* 手机端共用：服务地区（全球国家 → 中国省 → 市 → 区）。数据来自 /regions.json（服务端和旧页面也读同一份）。
 * 坐标是近似中心点（区/城市/首都/国家中心），只用于估算距离和匹配服务方；精确位置请用手动门牌。
 * 页面里用 PetWorldDistricts.ready 等数据加载完再渲染地址表单。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PetWorldDistricts = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  const state = { countries: [], china: [], loaded: false };
  const rad = (value) => value * Math.PI / 180;
  function km(a, b) {
    const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.sqrt(h));
  }
  function load(data) { state.countries = data.countries || []; state.china = data.china || []; state.loaded = true; return api; }
  const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const option = (value, label, selected) => '<option value="' + esc(value) + '"' + (selected ? ' selected' : '') + '>' + esc(label == null ? value : label) + '</option>';

  const province = (name) => state.china.find((item) => item.n === name);
  const cityOf = (provinceName, cityName) => { const p = province(provinceName); return p && p.cities.find((item) => item.n === cityName); };

  const api = {
    ready: null,
    load: load,
    get loaded() { return state.loaded; },
    get beijingDistricts() { const c = cityOf('北京市', '北京市'); return c && c.districts ? c.districts.map((item) => item.n) : []; },
    /** 国家下拉：中国排第一 */
    countryOptions: function (selected) {
      const sorted = state.countries.slice().sort((a, b) => (a[1] === '中国' ? -1 : b[1] === '中国' ? 1 : 0));
      return sorted.map((item) => option(item[1], item[1], item[1] === (selected || '中国'))).join('');
    },
    provinceOptions: function (selected) { return state.china.map((item) => option(item.n, item.n, item.n === (selected || '北京市'))).join(''); },
    cityOptions: function (provinceName, selected) {
      const p = province(provinceName);
      return (p ? p.cities : []).map((item) => option(item.n, item.n, item.n === selected)).join('') + option('其他城市（手动填写）', '其他城市（手动填写）', false);
    },
    /** 有区划清单的城市用下拉（与主人地址页同一份 regions.json）。 */
    hasDistrictList: function (provinceName, cityName) { const c = cityOf(provinceName, cityName); return Boolean(c && c.districts && c.districts.length); },
    districtNames: function (provinceName, cityName) {
      const c = cityOf(provinceName, cityName);
      return ((c && c.districts) || []).map((item) => item.n);
    },
    districtOptions: function (provinceName, cityName, selected) {
      const c = cityOf(provinceName, cityName);
      const listed = ((c && c.districts) || []).map((item) => option(item.n, item.n, item.n === selected)).join('');
      if (listed) return listed;
      // No catalog: caller should render a free-text field (same as owner address form).
      return option('__custom__', '手填区/县', selected === '__custom__' || !selected);
    },
    /** 名称 → 中心点 [纬度, 经度]：区 > 市 > 省 > 国家，按层级取，避免重名（长春也有朝阳区） */
    centre: function (place) {
      const p = province(place.province) || null;
      const cities = p ? p.cities : state.china.flatMap((item) => item.cities);
      const city = cities.find((item) => item.n === place.city);
      if (city && city.districts && place.district) {
        const d = city.districts.find((item) => item.n === place.district);
        if (d) return d.c;
      }
      if (city) return city.c;
      if (p) return p.c;
      const country = state.countries.find((item) => item[1] === place.country);
      return country ? [country[2], country[3]] : null;
    },
    /** 按定位找最近已收录地点：中国城市（150 公里内，北京取区 60 公里内）；否则只给最近的国家（粗略，需用户确认） */
    nearest: function (latitude, longitude) {
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
      const here = [latitude, longitude];
      let best = null;
      state.china.forEach(function (p) {
        p.cities.forEach(function (c) {
          const targets = c.districts && c.districts.length ? c.districts.map((d) => ({ district: d.n, c: d.c })) : [{ district: null, c: c.c }];
          targets.forEach(function (t) {
            const distance = km(here, t.c), limit = t.district ? 60 : 150;
            if (distance <= limit && (!best || distance < best.distanceKm)) best = { country: '中国', province: p.n, city: c.n, district: t.district, distanceKm: distance, precision: t.district ? 'DISTRICT' : 'CITY' };
          });
        });
      });
      if (best) return best;
      let country = null;
      state.countries.forEach(function (item) {
        const distance = km(here, [item[2], item[3]]);
        if (!country || distance < country.distanceKm) country = { country: item[1], province: null, city: null, district: null, distanceKm: distance, precision: 'COUNTRY' };
      });
      return country;
    },
    /** 宠托师服务区域的联想列表：北京各区、各城市、各省、各国家 */
    areaSuggestions: function () {
      const names = [];
      state.china.forEach(function (p) { names.push(p.n); p.cities.forEach(function (c) { names.push(c.n); (c.districts || []).forEach((d) => names.push(d.n)); }); });
      state.countries.forEach((item) => names.push(item[1]));
      return Array.from(new Set(names.concat(['全国', '全球'])));
    },
  };
  // 浏览器里自动加载数据；Node（测试）里由调用方 load(JSON)
  if (root && typeof root.fetch === 'function' && typeof document !== 'undefined') {
    // Bust stale CDN/browser cache so newly added city districts (e.g. 深圳) appear.
    api.ready = root.fetch('/regions.json?v=20261213-districts', { cache: 'no-cache' }).then((response) => response.json()).then(load).catch(function () { return api; });
  } else api.ready = Promise.resolve(api);
  return api;
});
