// image converter: camera raws (through rawler) and everything else (through the bundled ffmpeg) -> one zip of images

use std::collections::HashSet;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};

use chrono::NaiveDateTime;
use image::{DynamicImage, ImageDecoder};
use rawler::decoders::{RawDecodeParams, RawMetadata};
use rawler::exif::Exif;
use rawler::formats::tiff::{DirectoryWriter, GenericTiffReader, Rational, TiffWriter};
use rawler::formats::tiff::reader::TiffReader;
use rawler::imgop::develop::{Intermediate, ProcessingStep, RawDevelop};
use rawler::imgop::srgb::srgb_apply_gamma;
use rawler::rawsource::RawSource;
use rawler::tags::ExifTag;
use tauri::Emitter;
use zip::write::SimpleFileOptions;

const RAW_EXTS: [&str; 11] = ["arw", "cr2", "cr3", "nef", "nrw", "dng", "raf", "orf", "rw2", "pef", "srw"];
const IMAGE_EXTS: [&str; 16] = [
    "jpg", "jpeg", "jfif", "png", "webp", "heic", "heif", "avif", "tif", "tiff", "bmp", "gif", "ico", "jxl", "psd", "tga",
];

// raw sensor data comes out much darker than the photo the camera shows. this lifts it the same way without clipping
// anything; 2.3 is fitted against the camera's own jpegs from a ZV-E10 and a ZV-E10 II
fn camera_brightness(linear: f32) -> f32 {
    1.0 - (1.0 - linear.clamp(0.0, 1.0)).powf(2.3)
}

// from the exif: rawler's own raw.orientation always says "normal", which left portrait photos sideways
fn turn_upright(img: &mut DynamicImage, metadata: &RawMetadata) {
    if let Some(orientation) = metadata.exif.orientation.and_then(|o| image::metadata::Orientation::from_exif(o as u8)) {
        img.apply_orientation(orientation);
    }
}

// the photo, and its exif block
fn develop(path: &Path) -> Result<(DynamicImage, Option<Vec<u8>>), String> {
    let source = RawSource::new(path).map_err(|e| e.to_string())?;
    let decoder = rawler::get_decoder(&source).map_err(|e| e.to_string())?;
    let params = RawDecodeParams::default();
    let raw = decoder.raw_image(&source, &params, false).map_err(|e| e.to_string())?;
    let metadata = decoder.raw_metadata(&source, &params).map_err(|e| e.to_string())?;

    // gamma is left out here because the brightness curve has to go before it
    let mut steps = RawDevelop::default();
    steps.steps.retain(|s| *s != ProcessingStep::SRgb);
    let mut pixels = steps.develop_intermediate(&raw).map_err(|e| e.to_string())?;
    if let Intermediate::ThreeColor(rgb) = &mut pixels {
        rgb.for_each(|px| px.map(|v| srgb_apply_gamma(camera_brightness(v))));
    } else {
        return Err("not a color photo".to_string());
    }
    let mut img = pixels.to_dynamic_image().ok_or("couldn't build the image")?;
    turn_upright(&mut img, &metadata);
    let exif = exif_block(metadata).map_err(|e| eprintln!("no metadata for {}: {}", path.display(), e)).ok();
    Ok((img, exif))
}

// camera, lens, exposure, date and location of a raw photo, in the form other image files store them
fn exif_block(mut metadata: RawMetadata) -> rawler::formats::tiff::Result<Vec<u8>> {
    metadata.exif.orientation = Some(1); // the pixels are already upright, viewers mustn't turn them again
    let mut block = Cursor::new(Vec::new());
    let mut tiff = TiffWriter::new(&mut block)?;
    let (mut root, mut exif) = (DirectoryWriter::new(), DirectoryWriter::new());
    metadata.write_exif_tags(&mut tiff, &mut root, &mut exif)?;
    root.add_tag(ExifTag::Make, &metadata.make);
    root.add_tag(ExifTag::Model, &metadata.model);
    let exif_at = exif.build(&mut tiff)?;
    root.add_tag(ExifTag::ExifOffset, exif_at);
    tiff.build(root)?;
    Ok(block.into_inner())
}

// camera make, model and the rest
fn parse_exif(block: &[u8]) -> Option<(Option<String>, Option<String>, Exif)> {
    let tiff = GenericTiffReader::new_with_buffer(block, 0, 0, None).ok()?;
    let root = tiff.file().chain.first()?;
    let text = |tag: ExifTag| root.get_entry(tag).and_then(|e| e.value.as_string()).cloned();
    Some((text(ExifTag::Make), text(ExifTag::Model), Exif::new(root).ok()?))
}

// when the photo was taken, and the exif as xmp: windows explorer shows only xmp for pngs
fn read_exif(block: &[u8]) -> Option<(Option<NaiveDateTime>, String)> {
    let (make, model, exif) = parse_exif(block)?;
    let taken = exif.date_time_original.as_deref().and_then(exif_time);
    let fraction = |v: Option<Rational>| v.map(|v| format!("{}/{}", v.n, v.d));
    let fields = [
        ("tiff:Make", make),
        ("tiff:Model", model),
        ("aux:Lens", exif.lens_model),
        ("exif:DateTimeOriginal", taken.map(|t| t.format("%Y-%m-%dT%H:%M:%S").to_string())),
        ("exif:ExposureTime", fraction(exif.exposure_time)),
        ("exif:FNumber", fraction(exif.fnumber)),
        ("exif:FocalLength", fraction(exif.focal_length)),
        ("exif:ExposureBiasValue", exif.exposure_bias.map(|v| format!("{}/{}", v.n, v.d))),
        ("exif:MeteringMode", exif.metering_mode.map(|v| v.to_string())),
    ];
    let escape = |v: &str| v.trim_matches(['\0', ' ']).replace('&', "&amp;").replace('<', "&lt;").replace('"', "&quot;");
    let attributes: String = fields.iter().filter_map(|(name, v)| Some(format!(" {}=\"{}\"", name, escape(v.as_ref()?)))).collect();
    let iso = exif.iso_speed_ratings.map(|v| format!("<exif:ISOSpeedRatings><rdf:Seq><rdf:li>{}</rdf:li></rdf:Seq></exif:ISOSpeedRatings>", v));
    let xmp = format!(
        "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description rdf:about=\"\" \
        xmlns:tiff=\"http://ns.adobe.com/tiff/1.0/\" xmlns:exif=\"http://ns.adobe.com/exif/1.0/\" xmlns:aux=\"http://ns.adobe.com/exif/1.0/aux/\"{}>{}\
        </rdf:Description></rdf:RDF></x:xmpmeta>",
        attributes,
        iso.unwrap_or_default()
    );
    Some((taken, xmp))
}

// the exif as (label, value) lines for people; whatever the camera didn't record is left out
fn describe_exif(block: &[u8]) -> Option<Vec<(&'static str, String)>> {
    let (make, model, exif) = parse_exif(block)?;
    let clean = |v: Option<String>| v.map(|v| v.trim_matches(['\0', ' ']).to_string()).filter(|v| !v.is_empty());
    // cameras write 0 for "don't know", e.g. with a manual lens
    let number = |v: Option<Rational>| v.filter(|v| v.n > 0 && v.d > 0).map(|v| v.n as f64 / v.d as f64);
    let rounded = |v: f64| (v * 10.0).round() / 10.0;
    let camera = match (clean(make), clean(model)) {
        // some models already start with the brand
        (Some(make), Some(model)) if !model.to_lowercase().starts_with(&make.to_lowercase()) => Some(format!("{} {}", make, model)),
        (make, model) => model.or(make),
    };
    let degrees = |v: Option<[Rational; 3]>, side: Option<String>| {
        let [d, m, s] = v?.map(|v| v.n as f64 / v.d as f64);
        Some(format!("{:.5}° {}", d + m / 60.0 + s / 3600.0, clean(side)?)).filter(|t| !t.contains("NaN") && !t.contains("inf"))
    };
    let gps = exif.gps.unwrap_or_default();
    let location = degrees(gps.gps_latitude, gps.gps_latitude_ref).zip(degrees(gps.gps_longitude, gps.gps_longitude_ref));
    let fields = [
        ("camera", camera),
        ("lens", clean(exif.lens_model)),
        ("shutter", number(exif.exposure_time).map(|s| if s < 0.3 { format!("1/{} s", (1.0 / s).round()) } else { format!("{} s", rounded(s)) })),
        ("aperture", number(exif.fnumber).map(|f| format!("f/{}", rounded(f)))),
        ("iso", exif.iso_speed_ratings.filter(|v| *v > 0).map(|v| v.to_string())),
        ("focal length", number(exif.focal_length).map(|mm| format!("{} mm", rounded(mm)))),
        ("exposure", exif.exposure_bias.filter(|v| v.n != 0 && v.d != 0).map(|v| format!("{:+} ev", rounded(v.n as f64 / v.d as f64)))),
        ("flash", exif.flash.map(|v| if v & 1 == 1 { "on" } else { "off" }.to_string())), // the first bit says if it fired
        ("taken", exif.date_time_original.as_deref().and_then(exif_time).map(|t| t.format("%b %-d, %Y %-I:%M %p").to_string().to_lowercase())),
        ("location", location.map(|(lat, lon)| format!("{}, {}", lat, lon))),
    ];
    Some(fields.into_iter().filter_map(|(label, value)| Some((label, value?))).collect())
}

fn info(ffmpeg: &str, path: &Path) -> Result<Vec<(&'static str, String)>, String> {
    let block = if has_ext(path, &RAW_EXTS) {
        let source = RawSource::new(path).map_err(|e| e.to_string())?;
        let decoder = rawler::get_decoder(&source).map_err(|e| e.to_string())?;
        let metadata = decoder.raw_metadata(&source, &RawDecodeParams::default()).map_err(|e| e.to_string())?;
        Some(exif_block(metadata).map_err(|e| e.to_string())?)
    } else {
        read_with_ffmpeg(ffmpeg, path)?.1
    };
    Ok(block.and_then(|b| describe_exif(&b)).unwrap_or_default())
}

fn exif_time(text: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(text.trim_end_matches('\0'), "%Y:%m:%d %H:%M:%S").ok()
}

// the jpeg the camera stores inside every raw photo, far quicker than developing the photo itself
fn embedded_jpeg(path: &Path) -> Result<DynamicImage, String> {
    let source = RawSource::new(path).map_err(|e| e.to_string())?;
    let decoder = rawler::get_decoder(&source).map_err(|e| e.to_string())?;
    let params = RawDecodeParams::default();
    // cameras differ in which sizes they store
    let mut img = [decoder.preview_image(&source, &params), decoder.full_image(&source, &params), decoder.thumbnail_image(&source, &params)]
        .into_iter()
        .find_map(|found| found.ok().flatten())
        .ok_or("no preview in this photo")?;
    turn_upright(&mut img, &decoder.raw_metadata(&source, &params).map_err(|e| e.to_string())?);
    Ok(img)
}

// ffmpeg reads the file (and turns it upright) and hands it over as an uncompressed png, which keeps depth, transparency and exif
fn read_with_ffmpeg(ffmpeg: &str, path: &Path) -> Result<(DynamicImage, Option<Vec<u8>>), String> {
    let result = crate::quiet_command(Path::new(ffmpeg))
        .args(["-hide_banner", "-loglevel", "error", "-xerror", "-err_detect", "explode", "-i"])
        .arg(path)
        .args(["-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-compression_level", "0", "-pred", "none", "-"])
        .output()
        .map_err(|e| format!("Failed to run ffmpeg: {}", e))?;
    if !result.status.success() {
        return Err(String::from_utf8_lossy(&result.stderr).trim().to_string());
    }
    let mut png = image::codecs::png::PngDecoder::new(Cursor::new(&result.stdout)).map_err(|e| e.to_string())?;
    let profile = heic_profile(path).or(png.icc_profile().ok().flatten());
    let mut exif = png.exif_metadata().ok().flatten();
    if let Some(exif) = &mut exif {
        fix_pointers(exif);
    }
    let img = DynamicImage::from_decoder(png).map_err(|e| e.to_string())?;
    let img = match profile {
        Some(icc) => to_srgb(img, &icc),
        None => img,
    };
    Ok((img, exif))
}

// ffmpeg marks the links to the exposure and location parts as type 13, which windows doesn't follow. type 4 means the same
fn fix_pointers(exif: &mut [u8]) -> Option<()> {
    let little = exif.starts_with(b"II");
    let number = |bytes: &[u8]| bytes.iter().enumerate().fold(0, |n, (i, b)| n | (*b as usize) << (8 * if little { i } else { bytes.len() - 1 - i }));
    let start = number(exif.get(4..8)?);
    let count = number(exif.get(start..start + 2)?);
    for entry in 0..count {
        let kind = start + 2 + entry * 12 + 2;
        let kind = exif.get_mut(kind..kind + 2)?;
        if number(kind) == 13 {
            kind.copy_from_slice(if little { &[4, 0] } else { &[0, 4] });
        }
    }
    Some(())
}

// ffmpeg drops the color profile of iphone photos, so it's read from the file: a box of [size]["colr"]["prof"][profile]
fn heic_profile(path: &Path) -> Option<Vec<u8>> {
    if !has_ext(path, &["heic", "heif", "avif"]) {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let at = bytes.windows(8).position(|w| w == b"colrprof")?;
    let size = u32::from_be_bytes(bytes.get(at.checked_sub(4)?..at)?.try_into().ok()?) as usize;
    bytes.get(at + 8..(at - 4).checked_add(size)?).map(|icc| icc.to_vec())
}

// most of the output formats lose the color profile, and without it wide-color photos (iphones) look washed out.
// converted to plain srgb they look right everywhere
fn to_srgb(img: DynamicImage, icc: &[u8]) -> DynamicImage {
    use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};
    let Ok(profile) = ColorProfile::new_from_slice(icc) else { return img };
    if profile.color_space != DataColorSpace::Rgb {
        return img;
    }
    let Ok(transform) = profile.create_transform_16bit(Layout::Rgba, &ColorProfile::new_srgb(), Layout::Rgba, TransformOptions::default()) else {
        return img;
    };
    let deep = is_deep(&img);
    let pixels = img.to_rgba16();
    let mut converted = pixels.clone();
    if transform.transform(&pixels, &mut converted).is_err() {
        return img;
    }
    let converted = DynamicImage::ImageRgba16(converted);
    if deep { converted } else { DynamicImage::ImageRgba8(converted.into_rgba8()) }
}

fn is_deep(img: &DynamicImage) -> bool {
    img.color().bytes_per_pixel() / img.color().channel_count() > 1
}

// down to four kinds the encoders know: rgb or rgba (only if something really is see-through), in 8 or 16 bit
fn simplify(img: DynamicImage) -> DynamicImage {
    let see_through = img.color().has_alpha() && img.to_rgba16().pixels().any(|p| p.0[3] < u16::MAX);
    match (is_deep(&img), see_through) {
        (false, false) => DynamicImage::ImageRgb8(img.into_rgb8()),
        (false, true) => DynamicImage::ImageRgba8(img.into_rgba8()),
        (true, false) => DynamicImage::ImageRgb16(img.into_rgb16()),
        (true, true) => DynamicImage::ImageRgba16(img.into_rgba16()),
    }
}

struct Picture {
    img: DynamicImage,
    exif: Option<Vec<u8>>,
    xmp: Option<String>,
    taken: Option<NaiveDateTime>, // or when the file last changed
}

fn read_image(ffmpeg: &str, path: &Path) -> Result<Picture, String> {
    let (img, exif) = if has_ext(path, &RAW_EXTS) { develop(path)? } else { read_with_ffmpeg(ffmpeg, path)? };
    // broken metadata is no reason to lose the picture
    let (taken, xmp) = exif.as_deref().and_then(|e| std::panic::catch_unwind(|| read_exif(e)).ok().flatten()).unzip();
    let modified = || Some(chrono::DateTime::<chrono::Local>::from(path.metadata().ok()?.modified().ok()?).naive_local());
    Ok(Picture { img: simplify(img), exif, xmp, taken: taken.flatten().or_else(modified) })
}

fn preview(ffmpeg: &str, path: &Path) -> Result<Vec<u8>, String> {
    let img = if has_ext(path, &RAW_EXTS) {
        // some cameras' previews can't be read, then it takes the slow way
        embedded_jpeg(path).or_else(|_| develop(path).map(|(img, _)| img))?
    } else {
        read_with_ffmpeg(ffmpeg, path)?.0
    };
    // never scaled up, icons can be tiny
    let img = if img.width().max(img.height()) > 400 { img.thumbnail(400, 400) } else { img };
    let mut png = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(img.into_rgba8()).write_to(&mut png, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(png.into_inner())
}

// formats without transparency would show whatever color hides behind it, usually black
fn on_white(img: DynamicImage) -> DynamicImage {
    let mut pixels = img.into_rgba8();
    for p in pixels.pixels_mut() {
        let alpha = p.0[3] as u32;
        for c in &mut p.0[..3] {
            *c = ((*c as u32 * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
        }
        p.0[3] = 255;
    }
    DynamicImage::ImageRgb8(DynamicImage::ImageRgba8(pixels).into_rgb8())
}

// everything but png, which write_png does. quality is set high enough that you won't see a difference
fn write_with_ffmpeg(ffmpeg: &str, img: DynamicImage, format: &str, out: &Path) -> Result<(), String> {
    let img = if img.color().has_alpha() && matches!(format, "jpg" | "bmp") { on_white(img) } else { img };
    let (deep, alpha) = (is_deep(&img), img.color().has_alpha());
    let args: &[&str] = match format {
        "jpg" => &["-c:v", "mjpeg", "-qmin", "1", "-q:v", "1", "-pix_fmt", "yuvj444p"],
        "webp" => &["-c:v", "libwebp", "-quality", "95"],
        // avif keeps transparency in a second, gray picture; the encoder refuses it while it's still tagged as rgb
        "avif" if alpha => &[
            "-filter_complex", "[0:v]split[c][d];[d]alphaextract,format=gray,setparams=colorspace=unknown[a]", "-map", "[c]", "-map", "[a]", "-pix_fmt:0", "yuv444p", "-pix_fmt:1", "gray",
            "-c:v", "libaom-av1", "-crf", "15", "-cpu-used", "6", "-still-picture", "1",
        ],
        "avif" => &["-pix_fmt", if deep { "yuv444p10le" } else { "yuv444p" }, "-c:v", "libaom-av1", "-crf", "15", "-cpu-used", "6", "-still-picture", "1"],
        "tiff" => &["-compression_algo", "deflate"],
        "bmp" => &[],
        "gif" => &["-filter_complex", "[0:v]split[a][b];[a]palettegen[p];[b][p]paletteuse"], // 256 colors picked for this image
        _ => return Err("Unknown format.".to_string()),
    };
    let pixel_format = match (deep, alpha) {
        (false, false) => "rgb24",
        (false, true) => "rgba",
        (true, false) => "rgb48le",
        (true, true) => "rgba64le",
    };
    let mut child = crate::quiet_command(Path::new(ffmpeg))
        .args(["-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", pixel_format])
        .args(["-s", &format!("{}x{}", img.width(), img.height()), "-i", "-"])
        .args(args)
        .args(["-frames:v", "1"])
        .arg(out)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to run ffmpeg: {}", e))?;
    let sent = child.stdin.take().unwrap().write_all(img.as_bytes());
    let result = child.wait_with_output().map_err(|e| format!("Failed to run ffmpeg: {}", e))?;
    if !result.status.success() {
        return Err(String::from_utf8_lossy(&result.stderr).trim().to_string());
    }
    sent.map_err(|e| e.to_string())
}

// "DSC0001.png", then "DSC0001 (2).png" for a same-named photo from another folder
fn unique_name(stem: &str, ext: &str, used: &mut HashSet<String>) -> String {
    let mut name = format!("{}.{}", stem, ext);
    let mut n = 2;
    while !used.insert(name.to_lowercase()) {
        name = format!("{} ({}).{}", stem, n, ext);
        n += 1;
    }
    name
}

// right after the jpg's 2-byte start marker. one block holds at most 64 KB, anything bigger is left out
fn add_exif_to_jpg(jpg: &mut Vec<u8>, exif: &[u8]) {
    let Ok(size) = u16::try_from(exif.len() + 8) else { return };
    let block = [&[0xff, 0xe1], &size.to_be_bytes()[..], b"Exif\0\0", exif].concat();
    jpg.splice(2..2, block);
}

// written a few rows at a time so there's progress (0..1) to report
fn write_png(Picture { img, exif, xmp, .. }: Picture, out: impl std::io::Write, on_progress: impl Fn(f64)) -> Result<(), png::EncodingError> {
    let deep = is_deep(&img);
    let mut info = png::Info::with_size(img.width(), img.height());
    info.exif_metadata = exif.map(Into::into);
    let mut encoder = png::Encoder::with_info(out, info)?;
    if let Some(xmp) = xmp {
        encoder.add_itxt_chunk("XML:com.adobe.xmp".to_string(), xmp)?;
    }
    encoder.set_color(if img.color().has_alpha() { png::ColorType::Rgba } else { png::ColorType::Rgb });
    encoder.set_depth(if deep { png::BitDepth::Sixteen } else { png::BitDepth::Eight });
    encoder.set_compression(png::Compression::Balanced);
    encoder.set_filter(png::Filter::Adaptive);
    let mut png = encoder.write_header()?;
    let mut writer = png.stream_writer()?;
    let total = img.as_bytes().len();
    let mut written = 0;
    for rows in img.as_bytes().chunks(img.width() as usize * img.color().bytes_per_pixel() as usize * 64) {
        if deep {
            // png wants the big half of each 16-bit value first
            writer.write_all(&rows.chunks_exact(2).flat_map(|v| [v[1], v[0]]).collect::<Vec<u8>>())?;
        } else {
            writer.write_all(rows)?;
        }
        written += rows.len();
        on_progress(written as f64 / total as f64);
    }
    writer.finish()?;
    png.finish()
}

// how much of an image's time goes to reading it; the rest is writing the new one
const READ_SHARE: f64 = 0.25;

// pngs are encoded while they're saved, other formats are finished files by then
enum Output {
    Png(Picture),
    File(Vec<u8>),
}

impl Output {
    // on_progress picks up where convert left off
    fn save(self, mut out: impl Write, on_progress: impl Fn(f64)) -> Result<(), String> {
        match self {
            Output::Png(picture) => write_png(picture, out, |p| on_progress(READ_SHARE + p * (1.0 - READ_SHARE))).map_err(|e| e.to_string()),
            Output::File(bytes) => out.write_all(&bytes).map_err(|e| e.to_string()),
        }
    }
}

// two conversions can run at once, so each gets its own temp file
static NEXT_TEMP: AtomicUsize = AtomicUsize::new(0);

// the converted image, and when it was taken
fn convert(ffmpeg: &str, input: &Path, format: &str, on_progress: impl Fn(f64)) -> Result<(Output, Option<NaiveDateTime>), String> {
    // the decoder can panic on a damaged file, which shouldn't lose the other images
    let picture = std::panic::catch_unwind(|| read_image(ffmpeg, input)).unwrap_or_else(|_| Err("damaged file".to_string()))?;
    on_progress(READ_SHARE);
    let taken = picture.taken;
    if format == "png" {
        return Ok((Output::Png(picture), taken));
    }
    let temp = std::env::temp_dir().join(format!("critterDownloader-{}-{}.{}", std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed), format));
    let written = write_with_ffmpeg(ffmpeg, picture.img, format, &temp).and_then(|_| std::fs::read(&temp).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&temp);
    let mut bytes = written?;
    if let ("jpg", Some(exif)) = (format, picture.exif) {
        add_exif_to_jpg(&mut bytes, &exif);
    }
    Ok((Output::File(bytes), taken))
}

// a single image, saved as a plain file under its own name (or "name (2)", nothing is ever overwritten)
fn write_single(ffmpeg: &str, input: &Path, format: &str, folder: &Path, on_progress: impl Fn(f64)) -> Result<PathBuf, String> {
    let (result, _) = convert(ffmpeg, input, format, &on_progress).map_err(|e| {
        eprintln!("image {}: {}", input.display(), e);
        "that image can't be read, it may be damaged.".to_string()
    })?;
    let output = crate::unique_output(&folder.join(input.file_name().unwrap_or_default()), "", format)?;
    let mut file = std::fs::File::create_new(&output).map(std::io::BufWriter::new).map_err(|e| format!("Can't create the file: {}", e))?;
    let saved = result.save(&mut file, &on_progress).and_then(|_| file.flush().map_err(|e| e.to_string()));
    drop(file);
    if saved.is_err() {
        let _ = std::fs::remove_file(&output); // don't leave half an image behind
    }
    saved.map_err(|e| format!("Couldn't write the file: {}", e))?;
    on_progress(1.0);
    Ok(output)
}

// on_progress gets images done so far, e.g. 3.4 = three finished and the fourth at 40%
// returns the names of images that couldn't be converted; the rest are in the zip
fn write_zip(ffmpeg: &str, inputs: &[PathBuf], format: &str, file: std::fs::File, on_progress: impl Fn(f64)) -> Result<Vec<String>, String> {
    let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(file));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored); // images are already compressed
    let mut used = HashSet::new();
    let mut failed = Vec::new();
    for (i, input) in inputs.iter().enumerate() {
        match convert(ffmpeg, input, format, |p| on_progress(i as f64 + p)) {
            Ok((result, taken)) => {
                // the extracted files get the date the photo was taken or the image last changed (otherwise they'd all say 1980)
                let options = options.last_modified_time(taken.and_then(|t| t.try_into().ok()).unwrap_or_default());
                let stem = input.file_stem().unwrap_or_default().to_string_lossy();
                zip.start_file(unique_name(&stem, format, &mut used), options).map_err(|e| e.to_string())?;
                result.save(&mut zip, |p| on_progress(i as f64 + p)).map_err(|e| format!("Couldn't write to the zip: {}", e))?;
            }
            Err(e) => {
                eprintln!("image {}: {}", input.display(), e);
                failed.push(input.file_name().unwrap_or_default().to_string_lossy().to_string());
            }
        }
        on_progress(i as f64 + 1.0);
    }
    if failed.len() == inputs.len() {
        return Err("None of those images could be converted.".to_string());
    }
    let mut file = zip.finish().map_err(|e| format!("Couldn't finish the zip: {}", e))?;
    file.flush().map_err(|e| format!("Couldn't finish the zip: {}", e))?;
    Ok(failed)
}

fn has_ext(path: &Path, exts: &[&str]) -> bool {
    path.extension().is_some_and(|e| exts.iter().any(|ext| e.eq_ignore_ascii_case(ext)))
}

fn can_read(path: &Path) -> bool {
    has_ext(path, &RAW_EXTS) || has_ext(path, &IMAGE_EXTS)
}

#[tauri::command]
pub async fn photo_preview(app_handle: tauri::AppHandle, path: PathBuf) -> Result<tauri::ipc::Response, String> {
    if !can_read(&path) {
        return Err("Not an image the converter can read.".to_string());
    }
    let ffmpeg = crate::find_ffmpeg(&app_handle).ok_or("FFmpeg not found.")?;
    tokio::task::spawn_blocking(move || preview(&ffmpeg, &path))
        .await
        .map_err(|e| format!("Task failed: {}", e))?
        .map(tauri::ipc::Response::new)
}

#[derive(serde::Serialize)]
pub struct Converted {
    output: PathBuf,
    failed: Vec<String>, // names of images that aren't in the zip
}

#[tauri::command]
pub async fn photo_info(app_handle: tauri::AppHandle, path: PathBuf) -> Result<Vec<(&'static str, String)>, String> {
    if !can_read(&path) {
        return Err("Not an image the converter can read.".to_string());
    }
    let ffmpeg = crate::find_ffmpeg(&app_handle).ok_or("FFmpeg not found.")?;
    tokio::task::spawn_blocking(move || info(&ffmpeg, &path)).await.map_err(|e| format!("Task failed: {}", e))?
}

// one image is saved as itself, several as a zip
#[tauri::command]
pub async fn convert_photos(app_handle: tauri::AppHandle, inputs: Vec<PathBuf>, format: String, folder: PathBuf) -> Result<Converted, String> {
    if inputs.is_empty() || !inputs.iter().all(|p| can_read(p)) {
        return Err("Some of those aren't images the converter can read.".to_string());
    }
    if !folder.is_dir() {
        return Err("That folder isn't there anymore, pick another one.".to_string());
    }
    if !["png", "jpg", "webp", "avif", "tiff", "bmp", "gif"].contains(&format.as_str()) {
        return Err("Unknown format.".to_string());
    }
    let ffmpeg = crate::find_ffmpeg(&app_handle).ok_or("FFmpeg not found.")?;
    tokio::task::spawn_blocking(move || {
        let on_progress = |progress: f64| {
            let _ = app_handle.emit("photo-convert-progress", progress);
        };
        if let [input] = &inputs[..] {
            return write_single(&ffmpeg, input, &format, &folder, on_progress).map(|output| Converted { output, failed: Vec::new() });
        }
        let output = crate::unique_output(&folder.join("images.zip"), "", "zip")?;
        let file = std::fs::File::create_new(&output).map_err(|e| format!("Can't create the zip: {}", e))?;
        match write_zip(&ffmpeg, &inputs, &format, file, on_progress) {
            Ok(failed) => Ok(Converted { output, failed }),
            Err(e) => {
                let _ = std::fs::remove_file(&output); // don't leave a half-written zip behind
                Err(e)
            }
        }
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_named_photos_get_their_own_file() {
        let mut used = HashSet::new();
        let names = ["DSC1", "dsc1", "DSC2", "DSC1"].map(|s| unique_name(s, "png", &mut used));
        assert_eq!(names, ["DSC1.png", "dsc1 (2).png", "DSC2.png", "DSC1 (3).png"]);
    }

    #[test]
    fn exif_dates() {
        let t: zip::DateTime = exif_time("2026:12:27 17:05:08\0").unwrap().try_into().unwrap();
        assert_eq!((t.year(), t.month(), t.day(), t.hour(), t.minute(), t.second()), (2026, 12, 27, 17, 5, 8));
        assert!(["", "0000:00:00 00:00:00", "    :  :     :  :  "].iter().all(|t| exif_time(t).is_none()));
    }

    #[test]
    fn brightness_lifts_without_clipping() {
        assert_eq!((camera_brightness(0.0), camera_brightness(1.0)), (0.0, 1.0));
        let curve: Vec<f32> = (0..=1000).map(|i| camera_brightness(i as f32 / 1000.0)).collect();
        assert!(curve.windows(2).all(|w| w[0] < w[1]));
        assert!(camera_brightness(0.2) > 0.35);
    }

    #[test]
    fn metadata_survives() {
        let exif = Exif {
            orientation: Some(8),
            fnumber: Some(Rational { n: 28, d: 10 }),
            iso_speed_ratings: Some(400),
            exposure_time: Some(Rational { n: 1, d: 250 }),
            focal_length: Some(Rational { n: 0, d: 1 }),
            exposure_bias: Some(rawler::formats::tiff::SRational { n: -7, d: 10 }),
            date_time_original: Some("2026:12:27 17:05:08".to_string()),
            lens_model: Some("A & B \"16-50\"".to_string()),
            ..Default::default()
        };
        let metadata = RawMetadata { exif, make: "SONY".to_string(), model: "ZV-E10".to_string(), lens: None, unique_image_id: None, rating: None };
        let block = exif_block(metadata).unwrap();
        let tiff = GenericTiffReader::new_with_buffer(&block, 0, 0, None).unwrap();
        assert_eq!(Exif::new(tiff.root_ifd()).unwrap().orientation, Some(1)); // or viewers would turn it twice
        let (taken, xmp) = read_exif(&block).unwrap();
        assert_eq!(taken, exif_time("2026:12:27 17:05:08"));
        for part in ["tiff:Model=\"ZV-E10\"", "exif:FNumber=\"28/10\"", "<rdf:li>400<", "A &amp; B &quot;16-50&quot;", "2026-12-27T17:05:08"] {
            assert!(xmp.contains(part), "{part} missing in {xmp}");
        }
        assert!(read_exif(b"not exif").is_none());

        let lines = describe_exif(&block).unwrap();
        let expected = [("camera", "SONY ZV-E10"), ("lens", "A & B \"16-50\""), ("shutter", "1/250 s"), ("aperture", "f/2.8"), ("iso", "400"), ("exposure", "-0.7 ev"), ("taken", "dec 27, 2026 5:05 pm")];
        assert_eq!(lines, expected.map(|(label, value)| (label, value.to_string()))); // focal length 0 is left out

        let mut linked = *b"MM\0*\0\0\0\x08\0\x02\x01\x12\0\x03\0\0\0\x01\0\x01\0\0\x87\x69\0\x0d\0\0\0\x01\0\0\0\x22";
        fix_pointers(&mut linked).unwrap();
        assert_eq!((linked[13], linked[25]), (3, 4)); // only the pointer changed
        assert!(fix_pointers(&mut linked[..20]).is_none());

        let mut jpg = vec![0xff, 0xd8, 0xff, 0xdb];
        add_exif_to_jpg(&mut jpg, b"abcd");
        assert_eq!(jpg, [&[0xff, 0xd8, 0xff, 0xe1, 0, 12], &b"Exif\0\0abcd"[..], &[0xff, 0xdb]].concat());
    }

    #[test]
    fn transparency_becomes_white() {
        let img = image::RgbaImage::from_raw(3, 1, vec![0, 0, 0, 0, 255, 0, 0, 128, 10, 20, 30, 255]).unwrap();
        assert_eq!(on_white(DynamicImage::ImageRgba8(img)).as_bytes(), [255, 255, 255, 255, 127, 127, 10, 20, 30]);
    }

    #[test]
    fn wide_color_becomes_srgb() {
        let px = |rgb: [u8; 3], icc: &[u8]| to_srgb(DynamicImage::ImageRgb8(image::RgbImage::from_pixel(1, 1, image::Rgb(rgb))), icc).into_rgb8().get_pixel(0, 0).0;
        let p3 = moxcms::ColorProfile::new_display_p3().encode().unwrap();
        let [r, g, b] = px([200, 60, 40], &p3);
        assert!(r > 210 && g < 50 && b < 30, "{r} {g} {b}"); // same color, bigger numbers in the smaller space
        assert_eq!(px([128, 128, 128], &p3), [128, 128, 128]);
        assert_eq!(px([200, 60, 40], &moxcms::ColorProfile::new_srgb().encode().unwrap()), [200, 60, 40]);
        assert_eq!(px([200, 60, 40], b"not a profile"), [200, 60, 40]);
    }

    // needs only ffmpeg, but that isn't in the repo: cargo test -- --ignored
    #[test]
    #[ignore]
    fn single_image_never_harms_files() {
        let dir = std::env::temp_dir().join(format!("critter-single-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (original, broken) = (dir.join("a.png"), dir.join("broken.jpg"));
        image::RgbImage::from_pixel(40, 30, image::Rgb([200, 60, 40])).save(&original).unwrap();
        std::fs::write(&broken, b"nope").unwrap();
        let before = std::fs::read(&original).unwrap();
        let single = |input: &Path, format: &str| write_single("binaries/ffmpeg.exe", input, format, &dir, |_| {});

        assert_eq!(single(&original, "png").unwrap(), dir.join("a (2).png")); // same folder, same format
        assert_eq!(single(&original, "png").unwrap(), dir.join("a (3).png"));
        assert_eq!(std::fs::read(&original).unwrap(), before);
        assert!(single(&broken, "png").is_err());
        assert!(!dir.join("broken.png").exists());
        for format in ["jpg", "webp"] {
            let output = single(&original, format).unwrap();
            assert_eq!(output, dir.join(format!("a.{}", format)));
            assert_eq!(read_with_ffmpeg("binaries/ffmpeg.exe", &output).unwrap().0.width(), 40);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // needs real images: IMAGES="a.arw;b.heic" FORMATS="png;jpg" OUT=folder cargo test --release -- --ignored --nocapture
    #[test]
    #[ignore]
    fn converts_real_images() {
        let list = |name: &str| std::env::var(name).unwrap().split(';').map(String::from).collect::<Vec<_>>();
        let inputs: Vec<PathBuf> = list("IMAGES").iter().map(PathBuf::from).collect();
        let out = PathBuf::from(std::env::var("OUT").unwrap());
        for input in &inputs {
            let size = preview("binaries/ffmpeg.exe", input).map(|p| image::load_from_memory(&p).unwrap()).map(|p| (p.width(), p.height()));
            println!("info {} {:?}", input.file_name().unwrap().display(), info("binaries/ffmpeg.exe", input));
            println!("preview {} {:?}", input.file_name().unwrap().display(), size);
        }
        std::thread::scope(|threads| {
            for format in list("FORMATS") {
                let (inputs, output) = (&inputs, out.join(format!("{}.zip", format)));
                threads.spawn(move || {
                    let progress = std::cell::RefCell::new(vec![0.0]);
                    let started = std::time::Instant::now();
                    let failed = write_zip("binaries/ffmpeg.exe", inputs, &format, std::fs::File::create(&output).unwrap(), |p| progress.borrow_mut().push(p)).unwrap();
                    assert!(progress.borrow().is_sorted() && *progress.borrow().last().unwrap() == inputs.len() as f64);
                    println!("{} {:?} failed: {:?}", format, started.elapsed(), failed);
                });
            }
        });
    }
}
