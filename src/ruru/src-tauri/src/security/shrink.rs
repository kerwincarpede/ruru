use std::io::Cursor;

use image::{ImageFormat, ImageReader, Limits, RgbImage, codecs::jpeg::JpegEncoder, imageops};

use super::frigate::Area;

const QUALITY: u8 = 80;
const LARGEST: u32 = 8192;

pub fn to_height(jpeg: Vec<u8>, height: u32) -> Vec<u8> {
    smaller(&jpeg, height).unwrap_or(jpeg)
}

fn decode(jpeg: &[u8]) -> Option<RgbImage> {
    let mut limits = Limits::default();
    limits.max_image_width = Some(LARGEST);
    limits.max_image_height = Some(LARGEST);
    let mut reader = ImageReader::with_format(Cursor::new(jpeg), ImageFormat::Jpeg);
    reader.limits(limits);
    Some(reader.decode().ok()?.into_rgb8())
}

fn encode(picture: &RgbImage) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, QUALITY)
        .encode_image(picture)
        .ok()?;
    Some(out)
}

fn smaller(jpeg: &[u8], height: u32) -> Option<Vec<u8>> {
    let picture = decode(jpeg)?;
    if picture.height() <= height {
        return None;
    }
    let width = u64::from(picture.width()) * u64::from(height) / u64::from(picture.height());
    let width = u32::try_from(width).ok()?.max(1);
    let small = imageops::thumbnail(&picture, width, height);
    let out = encode(&small)?;
    (out.len() < jpeg.len()).then_some(out)
}

const REACH: f32 = 1.8;
const LEAST: f32 = 260.0 / 1080.0;

fn square(width: u32, height: u32, area: Area) -> (u32, u32, u32) {
    let (wide, high) = (width as f32, height as f32);
    let longer = (area.w * wide).max(area.h * high);
    let side = (longer * REACH).max(LEAST * high).min(wide.min(high));
    let start = |centre: f32, room: f32| (centre - side / 2.0).clamp(0.0, room - side) as u32;
    (
        start((area.x + area.w / 2.0) * wide, wide),
        start((area.y + area.h / 2.0) * high, high),
        side as u32,
    )
}

pub fn closeup(jpeg: &[u8], area: Area, size: u32) -> Option<Vec<u8>> {
    let picture = decode(jpeg)?;
    let (x, y, side) = square(picture.width(), picture.height(), area);
    let part = imageops::crop_imm(&picture, x, y, side.max(1), side.max(1)).to_image();
    encode(&imageops::resize(
        &part,
        size,
        size,
        imageops::FilterType::Triangle,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PICTURE: &[u8] = include_bytes!("../../security-agent/test-picture.jpg");

    fn size(jpeg: &[u8]) -> (u32, u32) {
        let picture = image::load_from_memory_with_format(jpeg, ImageFormat::Jpeg).unwrap();
        (picture.width(), picture.height())
    }

    #[test]
    fn a_picture_shrinks_to_the_height_and_keeps_its_shape() {
        let (width, height) = size(PICTURE);
        let small = to_height(PICTURE.to_vec(), height / 2);
        assert_eq!(size(&small), (width * (height / 2) / height, height / 2));
        assert!(small.len() < PICTURE.len());
    }

    #[test]
    fn a_small_or_broken_picture_goes_as_it_is() {
        let (_, height) = size(PICTURE);
        assert_eq!(to_height(PICTURE.to_vec(), height), PICTURE);
        assert_eq!(to_height(vec![0xff, 0xd8, 0xff], 360), [0xff, 0xd8, 0xff]);
    }

    #[test]
    fn a_close_up_is_a_square_around_the_box_and_stays_in_the_picture() {
        let area = |x, y, w, h| Area { x, y, w, h };
        let (x, y, side) = square(1920, 1080, area(0.5, 0.5, 0.05, 0.25));
        assert_eq!((side, x + side / 2), (486, 1007));
        assert_eq!(y + side / 2, 675);
        assert_eq!(
            square(1920, 1080, area(0.99, 0.0, 0.01, 0.01)),
            (1660, 0, 260)
        );
        assert_eq!(square(1920, 1080, area(0.0, 0.0, 1.0, 1.0)).2, 1080);
        let close = closeup(PICTURE, area(0.4, 0.4, 0.2, 0.2), 448).unwrap();
        assert_eq!(size(&close), (448, 448));
        assert_eq!(closeup(b"no", area(0.4, 0.4, 0.2, 0.2), 448), None);
    }
}
