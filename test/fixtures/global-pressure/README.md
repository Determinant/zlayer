# GFS pressure reference

`gfs-20261124-12-f000.grib2` is the complete PRMSL message, acquired from the
NOAA GFS public S3 object identified in `reference.json`. Only the indexed byte
range was downloaded. The reference retains its URL, ETag, range and raw SHA-256.

GDAL 3.12.2 (rasterio) independently decoded every cell. GDAL rotates longitudes
to −180…179.75; rotate its rows 720 columns to recover the source's 0…359.75 order.
The reference hash is SHA-256 of all 1,440 × 721 samples rounded to integer Pa,
serialized as little-endian int32. This comparison tolerates sub-Pa differences
in floating-point scale evaluation; the application retains float32 Pa, without
this quantization. Direct comparison during qualification found a maximum
difference of 0.0078125 Pa. Selected independent float32 values are also retained.

Reproduce the hash with `numpy.round(numpy.roll(dataset.read(1), 720,
axis=1).astype('float64')).astype('<i4').tobytes()` and SHA-256. The production
decoder and contour code do not depend on GDAL, rasterio or numpy.
