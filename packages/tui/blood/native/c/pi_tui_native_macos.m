#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define PI_NATIVE_MAX_CLIPBOARD_BYTES ((size_t)67108864)

static int64_t pi_copy_result(const uint8_t* data, size_t length, uint8_t* out, size_t capacity) {
    if (length == 0) return -2;
    if (length > PI_NATIVE_MAX_CLIPBOARD_BYTES) return -3;
    if (!data && length > 0) return -3;
    if (!out || capacity < length) return (int64_t)length;
    memcpy(out, data, length);
    return (int64_t)length;
}

static int64_t pi_read_clipboard_text(uint8_t* out, size_t capacity) {
    NSPasteboard* pasteboard = [NSPasteboard generalPasteboard];
    if (!pasteboard) return -1;
    NSString* text = [pasteboard stringForType:NSPasteboardTypeString];
    if (!text) return -2;
    const char* utf8 = text.UTF8String;
    if (!utf8) return -3;
    size_t length = [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
    if (length == 0) return -2;
    return pi_copy_result((const uint8_t*)utf8, length, out, capacity);
}

static int64_t pi_read_clipboard_image(uint8_t* out, size_t capacity) {
    NSPasteboard* pasteboard = [NSPasteboard generalPasteboard];
    if (!pasteboard) return -1;
    if (![pasteboard availableTypeFromArray:@[ NSPasteboardTypePNG, NSPasteboardTypeTIFF ]]) return -2;
    NSData* png = [pasteboard dataForType:NSPasteboardTypePNG];
    if (!png) {
        NSImage* image = [[NSImage alloc] initWithPasteboard:pasteboard];
        NSData* tiff = image ? image.TIFFRepresentation : nil;
        NSBitmapImageRep* bitmap = tiff ? [NSBitmapImageRep imageRepWithData:tiff] : nil;
        png = bitmap ? [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}] : nil;
    }
    if (!png) return -3;
    if (png.length == 0) return -2;
    return pi_copy_result((const uint8_t*)png.bytes, png.length, out, capacity);
}

static int64_t pi_read_clipboard_file_paths(uint8_t* out, size_t capacity) {
    NSPasteboard* pasteboard = [NSPasteboard generalPasteboard];
    if (!pasteboard) return -1;
    NSArray* urls = [pasteboard readObjectsForClasses:@[ [NSURL class] ]
        options:@{ NSPasteboardURLReadingFileURLsOnlyKey: @YES }];
    if (!urls || urls.count == 0) return -2;
    size_t total = 0;
    for (NSURL* url in urls) {
        const char* path = url.fileSystemRepresentation;
        if (!path) continue;
        size_t length = strlen(path);
        if (length == 0) continue;
        if (length >= PI_NATIVE_MAX_CLIPBOARD_BYTES ||
            total > PI_NATIVE_MAX_CLIPBOARD_BYTES - 1 - length) {
            return -3;
        }
        total += length + 1;
    }
    if (total == 0) return -2;
    uint8_t* paths = (uint8_t*)malloc(total);
    if (!paths) return -3;
    uint8_t* cursor = paths;
    for (NSURL* url in urls) {
        const char* path = url.fileSystemRepresentation;
        if (!path) continue;
        size_t length = strlen(path);
        if (length == 0) continue;
        memcpy(cursor, path, length);
        cursor[length] = 0;
        cursor += length + 1;
    }
    int64_t result = pi_copy_result(paths, total, out, capacity);
    free(paths);
    return result;
}

int64_t pi_tui_native_clipboard_read(int32_t kind, uint8_t* out, size_t capacity) {
    int64_t result = -3;
    @autoreleasepool {
        if (kind == 0) {
            result = pi_read_clipboard_text(out, capacity);
        } else if (kind == 1) {
            result = pi_read_clipboard_image(out, capacity);
        } else if (kind == 2) {
            result = pi_read_clipboard_file_paths(out, capacity);
        }
    }
    return result;
}

int32_t pi_tui_native_clipboard_write_text(const uint8_t* data, size_t length) {
    if (!data && length > 0) return -3;
    if (length > PI_NATIVE_MAX_CLIPBOARD_BYTES) return -3;
    int32_t result = -3;
    @autoreleasepool {
        NSPasteboard* pasteboard = [NSPasteboard generalPasteboard];
        if (!pasteboard) {
            result = -1;
        } else {
            NSString* text = length == 0
                ? @""
                : [[NSString alloc] initWithBytes:data length:length encoding:NSUTF8StringEncoding];
            if (!text) {
                result = -3;
            } else {
                [pasteboard clearContents];
                if ([pasteboard setString:text forType:NSPasteboardTypeString]) {
                    result = 0;
                }
            }
        }
    }
    return result;
}

static const char* pi_normalize_name(const uint8_t* name, size_t length, char* buffer, size_t capacity) {
    if (!name || length == 0 || length >= capacity) return 0;
    for (size_t index = 0; index < length; index++) {
        uint8_t value = name[index];
        if (value >= 'A' && value <= 'Z') value = (uint8_t)(value - 'A' + 'a');
        if (value < 0x20 || value > 0x7e) return 0;
        buffer[index] = (char)value;
    }
    buffer[length] = 0;
    return buffer;
}

int32_t pi_tui_native_modifier_pressed(const uint8_t* name, size_t length) {
    char normalized[32];
    const char* key = pi_normalize_name(name, length, normalized, sizeof(normalized));
    if (!key) return 0;
    CGEventFlags mask = 0;
    if (strcmp(key, "shift") == 0) {
        mask = kCGEventFlagMaskShift;
    } else if (strcmp(key, "control") == 0) {
        mask = kCGEventFlagMaskControl;
    } else if (strcmp(key, "option") == 0 || strcmp(key, "alt") == 0) {
        mask = kCGEventFlagMaskAlternate;
    } else if (strcmp(key, "command") == 0 || strcmp(key, "super") == 0 || strcmp(key, "win") == 0) {
        mask = kCGEventFlagMaskCommand;
    } else {
        return 0;
    }
    CGEventFlags flags = CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState);
    return (flags & mask) != 0 ? 1 : 0;
}

int32_t pi_tui_native_enable_virtual_terminal_input(void) {
    return 0;
}
