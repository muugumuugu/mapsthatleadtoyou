/**
 * offline-storage.js
 * IndexedDB schema + tile management for offline maps.
 * Works 100% client-side; no server needed.
 */

class OfflineMapDB {
  constructor() {
    this.db = null;
  }

  async init() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('map_navigator', 1);

      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        this.db = req.result;
        resolve();
      };

      req.onupgradeneeded = (e) => {
        const db = e.target.result;

        // Store map metadata (name, bbox, zoom levels, style, download date, size)
        if (!db.objectStoreNames.contains('maps')) {
          const mapStore = db.createObjectStore('maps', { keyPath: 'id', autoIncrement: true });
          mapStore.createIndex('name', 'name', { unique: false });
          mapStore.createIndex('downloaded_at', 'downloaded_at', { unique: false });
        }

        // Store individual tiles: key = "z/x/y/style"
        if (!db.objectStoreNames.contains('tiles')) {
          const tileStore = db.createObjectStore('tiles', { keyPath: 'key' });
          tileStore.createIndex('map_id', 'map_id', { unique: false });
          tileStore.createIndex('z', 'z', { unique: false });
          tileStore.createIndex('created_at', 'created_at', { unique: false });
        }

        // Optional: POI cache (GeoJSON features)
        if (!db.objectStoreNames.contains('poi')) {
          const poiStore = db.createObjectStore('poi', { keyPath: 'id', autoIncrement: true });
          poiStore.createIndex('map_id', 'map_id', { unique: false });
          poiStore.createIndex('name', 'name', { unique: false });
        }

        // Optional: Pre-computed routes (GeoJSON LineStrings)
        if (!db.objectStoreNames.contains('routes')) {
          db.createObjectStore('routes', { keyPath: 'id', autoIncrement: true })
            .createIndex('map_id', 'map_id', { unique: false });
        }
      };
    });
  }

  /**
   * Save a map's metadata.
   * Returns map_id for later tile associations.
   */
  async saveMapMetadata(name, bbox, zoom_levels, style, size_mb) {
    const mapDoc = {
      name,
      bbox, // [west, south, east, north]
      zoom_levels,
      style,
      size_mb,
      downloaded_at: Date.now(),
    };

    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('maps', 'readwrite');
      const store = tx.objectStore('maps');
      const req = store.add(mapDoc);

      req.onsuccess = () => resolve(req.result); // returns map_id
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Store a tile blob in IndexedDB.
   * key format: "z/x/y/style" (e.g., "17/63324/51234/osm")
   */
  async saveTile(z, x, y, style, blob, map_id) {
    const key = `${z}/${x}/${y}/${style}`;
    const tileDoc = {
      key,
      z, x, y, style,
      map_id,
      blob,
      created_at: Date.now(),
    };

    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('tiles', 'readwrite');
      const store = tx.objectStore('tiles');
      const req = store.put(tileDoc);

      req.onsuccess = () => resolve(key);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Retrieve a tile blob by z/x/y/style.
   * Returns null if not found.
   */
  async getTile(z, x, y, style) {
    const key = `${z}/${x}/${y}/${style}`;

    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('tiles', 'readonly');
      const store = tx.objectStore('tiles');
      const req = store.get(key);

      req.onsuccess = () => resolve(req.result?.blob || null);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * List all downloaded maps.
   */
  async listMaps() {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('maps', 'readonly');
      const store = tx.objectStore('maps');
      const req = store.getAll();

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Get map metadata by ID.
   */
  async getMapMetadata(map_id) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('maps', 'readonly');
      const store = tx.objectStore('maps');
      const req = store.get(map_id);

      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Count tiles for a map.
   */
  async countTilesForMap(map_id) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('tiles', 'readonly');
      const store = tx.objectStore('tiles');
      const index = store.index('map_id');
      const req = index.count(map_id);

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Delete a map and all its tiles.
   */
  async deleteMap(map_id) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['maps', 'tiles'], 'readwrite');

      // Delete map metadata
      const mapStore = tx.objectStore('maps');
      mapStore.delete(map_id);

      // Delete all tiles for this map
      const tileStore = tx.objectStore('tiles');
      const index = tileStore.index('map_id');
      index.openCursor(IDBKeyRange.only(map_id)).onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /**
   * Save POI features for a map.
   * geojson: { type: "FeatureCollection", features: [...] }
   */
  async savePOI(map_id, geojson) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('poi', 'readwrite');
      const store = tx.objectStore('poi');

      geojson.features?.forEach(feat => {
        const doc = {
          map_id,
          name: feat.properties?.name || 'Unnamed',
          geometry: feat.geometry,
          properties: feat.properties,
          created_at: Date.now(),
        };
        store.add(doc);
      });

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /**
   * Search POI by name (simple substring match).
   */
  async searchPOI(map_id, query) {
    const results = [];
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('poi', 'readonly');
      const store = tx.objectStore('poi');
      const index = store.index('map_id');

      index.openCursor(IDBKeyRange.only(map_id)).onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const poi = cursor.value;
          if (poi.name.toLowerCase().includes(query.toLowerCase())) {
            results.push(poi);
          }
          cursor.continue();
        } else {
          resolve(results);
        }
      };

      tx.onerror = () => reject(tx.error);
    });
  }
}

/**
 * Tile downloader: fetch tiles for a bbox and store in IndexedDB.
 */
class TileDownloader {
  constructor(db, onProgress) {
    this.db = db;
    this.onProgress = onProgress || (() => {});
  }

  /**
   * Calculate which tiles to download for a bbox at given zoom level.
   * Returns array of { z, x, y } objects.
   */
  static tilesForBbox(bbox, zoom) {
    const [west, south, east, north] = bbox;
    const tiles = [];

    // Convert lon/lat to tile coordinates
    function lngLatToTile(lon, lat, zoom) {
      const n = 2 ** zoom;
      const xtile = Math.floor(((lon + 180) / 360) * n);
      const ytile = Math.floor(
        ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n
      );
      return [xtile, ytile];
    }

    const [xmin, ymax] = lngLatToTile(west, north, zoom);
    const [xmax, ymin] = lngLatToTile(east, south, zoom);

    for (let x = xmin; x <= xmax; x++) {
      for (let y = ymin; y <= ymax; y++) {
        tiles.push({ z: zoom, x, y });
      }
    }

    return tiles;
  }

  /**
   * Get tile URL for OpenStreetMap or other tile providers.
   */
  static getTileUrl(z, x, y, style = 'osm') {
    const urls = {
      osm: `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
      osm_hot: `https://tile-{s}.openstreetmap.fr/hot/${z}/${x}/${y}.png`,
      cartodb_positron: `https://{s}.basemaps.cartocdn.com/light_all/${z}/${x}/${y}.png`,
      cartodb_dark: `https://{s}.basemaps.cartocdn.com/dark_all/${z}/${x}/${y}.png`,
      cartodb_voyager: `https://{s}.basemaps.cartocdn.com/rastertiles/voyager/${z}/${x}/${y}.png`,
      opentopomap: `https://{s}.tile.opentopomap.org/${z}/${x}/${y}.png`,
      esri_satellite: `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
    };

    let url = urls[style] || urls.osm;
    // Replace {s} with a random server (for CDN load balancing)
    if (url.includes('{s}')) {
      const servers = ['a', 'b', 'c'];
      const server = servers[Math.floor(Math.random() * servers.length)];
      url = url.replace('{s}', server);
    }
    return url;
  }

  /**
   * Download all tiles for bbox across zoom levels.
   * Returns { total, downloaded, failed, size_mb }
   */
  async downloadMapTiles(name, bbox, zoom_levels, style = 'osm') {
    // Step 1: Calculate all tiles needed
    let allTiles = [];
    for (const z of zoom_levels) {
      allTiles = allTiles.concat(TileDownloader.tilesForBbox(bbox, z));
    }

    const total = allTiles.length;
    let downloaded = 0;
    let failed = 0;
    let totalSize = 0;
    const tileBlobs = []; // Collect blobs before saving metadata

    this.onProgress({ stage: 'downloading', downloaded, total, failed });

    // Step 2: Fetch all tiles first
    for (const tile of allTiles) {
      try {
        const url = TileDownloader.getTileUrl(tile.z, tile.x, tile.y, style);
        const response = await fetch(url, { signal: AbortSignal.timeout(5000) });

        if (!response.ok) {
          failed++;
          this.onProgress({ stage: 'downloading', downloaded, total, failed });
          continue;
        }

        const blob = await response.blob();
        totalSize += blob.size;
        tileBlobs.push({ tile, blob });

        downloaded++;
        this.onProgress({ stage: 'downloading', downloaded, total, failed });
      } catch (err) {
        console.error(`Tile ${tile.z}/${tile.x}/${tile.y} failed:`, err);
        failed++;
        this.onProgress({ stage: 'downloading', downloaded, total, failed });
      }
    }

    // Step 3: Save map metadata FIRST
    const size_mb = (totalSize / (1024 * 1024)).toFixed(2);
    const map_id = await this.db.saveMapMetadata(name, bbox, zoom_levels, style, size_mb);

    // Step 4: NOW store all tiles with the map_id (await each one)
    this.onProgress({ stage: 'storing', downloaded, total, failed });
    for (const { tile, blob } of tileBlobs) {
      try {
        await this.db.saveTile(tile.z, tile.x, tile.y, style, blob, map_id);
      } catch (err) {
        console.error(`Failed to store tile ${tile.z}/${tile.x}/${tile.y}:`, err);
      }
    }

    return {
      map_id,
      total,
      downloaded,
      failed,
      size_mb,
      success: failed === 0,
    };
  }
}

/**
 * Leaflet layer that uses IndexedDB tiles, falls back to network.
 */
class OfflineTileLayer extends L.TileLayer {
  constructor(bbox, zoom_levels, style, db, map_id, options = {}) {
    // Create a dummy URL for Leaflet (we'll override createTile)
    const dummyUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    super(dummyUrl, { ...options, maxZoom: Math.max(...zoom_levels) });

    this.db = db;
    this.map_id = map_id;
    this.style = style;
  }

  createTile(coords, done) {
    const img = document.createElement('img');
    img.className = 'leaflet-tile';
    img.style.width = this.getTileSize().x + 'px';
    img.style.height = this.getTileSize().y + 'px';

    (async () => {
      try {
        // Try IndexedDB first
        const blob = await this.db.getTile(coords.z, coords.x, coords.y, this.style);

        if (blob) {
          // Tile found in cache
          img.src = URL.createObjectURL(blob);
          img.onload = () => done(null, img);
          img.onerror = () => done(new Error('Blob display failed'));
        } else {
          // Tile not in cache, try network
          const url = TileDownloader.getTileUrl(coords.z, coords.x, coords.y, this.style);

          try {
            const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            const networkBlob = await response.blob();

            // Cache it for next time (don't await, just fire and forget)
            this.db.saveTile(coords.z, coords.x, coords.y, this.style, networkBlob, this.map_id)
              .catch(err => console.error('Failed to cache tile:', err));

            // Display the tile
            img.src = URL.createObjectURL(networkBlob);
            img.onload = () => done(null, img);
            img.onerror = () => done(new Error('Tile display failed'));
          } catch (netErr) {
            console.warn(`Tile ${coords.z}/${coords.x}/${coords.y} not available: ${netErr.message}`);
            done(new Error('Tile not cached and network unavailable'));
          }
        }
      } catch (err) {
        console.error('Tile load error:', err);
        done(err);
      }
    })();

    return img;
  }
}

// Export for use in point_picker.html
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { OfflineMapDB, TileDownloader, OfflineTileLayer };
}
