import { NextRequest } from 'next/server';
import { handleError, jsonError, jsonIntegrationError, jsonOk } from '@/app/api/_utils';
import { requireCurrentUser } from '@/server/auth/session';
import { nearestPlace } from '@/lib/regions';
import { GeocodeError, reverseGeocode, searchAddresses, type ProviderConfig } from '@/server/addresses/geocoding';

function readProviderConfig(): ProviderConfig {
  return {
    amapKey: process.env.AMAP_WEB_SERVICE_KEY?.trim() || undefined,
    tencentKey: process.env.TENCENT_MAP_KEY?.trim() || undefined,
  };
}

export async function GET(request: NextRequest) {
  try {
    await requireCurrentUser();
    const { searchParams } = new URL(request.url);
    const q = (searchParams.get('q') || '').trim();
    const city = (searchParams.get('city') || '').trim();
    const latParam = searchParams.get('lat');
    const lngParam = searchParams.get('lng');
    const hasLat = latParam !== null && latParam.trim() !== '';
    const hasLng = lngParam !== null && lngParam.trim() !== '';

    if (hasLat || hasLng) {
      if (!hasLat || !hasLng) return jsonError('INVALID_INPUT', '坐标格式不正确', 400);
      const outcome = await reverseGeocode({
        latitude: Number(latParam),
        longitude: Number(lngParam),
        config: readProviderConfig(),
        localLookup: (lat, lng) => {
          const place = nearestPlace(lat, lng);
          if (!place) return null;
          return {
            country: place.country || '中国',
            province: place.province || '',
            city: place.city || '',
            district: place.district || '',
          };
        },
      });
      return jsonOk({ result: outcome.result, source: outcome.source });
    }

    if (q.length < 2) return jsonError('INVALID_INPUT', '请提供搜索关键词或经纬度', 400);
    const outcome = await searchAddresses({
      query: q,
      city: city || undefined,
      config: readProviderConfig(),
    });
    return jsonOk({ items: outcome.items, source: outcome.source });
  } catch (error) {
    if (error instanceof GeocodeError) {
      if (error.code === 'INVALID_INPUT') return jsonError('INVALID_INPUT', error.message, 400);
      return jsonIntegrationError(error.code, error.message, error.status);
    }
    return handleError(error);
  }
}
