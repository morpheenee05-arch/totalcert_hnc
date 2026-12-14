package dev.jbootstrap.payload.mem;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;

/** Minimal PE32/PE32+ parser for in-memory native loaders. */
final class PeImage {

    static final int MACHINE_AMD64 = 0x8664;
    static final int IMAGE_FILE_DLL = 0x2000;
    static final int IMAGE_SUBSYSTEM_WINDOWS_GUI = 2;
    static final int IMAGE_SUBSYSTEM_WINDOWS_CUI = 3;
    static final int DIR_IMPORT = 1;
    static final int DIR_BASERELOC = 5;
    static final int DIR_TLS = 9;
    static final int DIR_COM = 14;

    record Section(String name, int virtualAddress, int virtualSize, int rawDataOffset, int rawDataSize, int characteristics) {}

    final byte[] raw;
    final boolean pe32Plus;
    final int machine;
    final int characteristics;
    final int subsystem;
    final long imageBase;
    final int sizeOfImage;
    final int sizeOfHeaders;
    final int entryPointRva;
    final int importDirRva;
    final int importDirSize;
    final int relocDirRva;
    final int relocDirSize;
    final int tlsDirRva;
    final int tlsDirSize;
    final List<Section> sections;

    private PeImage(
            byte[] raw,
            boolean pe32Plus,
            int machine,
            int characteristics,
            int subsystem,
            long imageBase,
            int sizeOfImage,
            int sizeOfHeaders,
            int entryPointRva,
            int importDirRva,
            int importDirSize,
            int relocDirRva,
            int relocDirSize,
            int tlsDirRva,
            int tlsDirSize,
            List<Section> sections) {
        this.raw = raw;
        this.pe32Plus = pe32Plus;
        this.machine = machine;
        this.characteristics = characteristics;
        this.subsystem = subsystem;
        this.imageBase = imageBase;
        this.sizeOfImage = sizeOfImage;
        this.sizeOfHeaders = sizeOfHeaders;
        this.entryPointRva = entryPointRva;
        this.importDirRva = importDirRva;
        this.importDirSize = importDirSize;
        this.relocDirRva = relocDirRva;
        this.relocDirSize = relocDirSize;
        this.tlsDirRva = tlsDirRva;
        this.tlsDirSize = tlsDirSize;
        this.sections = sections;
    }

    static PeImage parse(byte[] data) throws PeLoadException {
        return parse(data, false);
    }

    static PeImage parse(byte[] data, boolean allowDll) throws PeLoadException {
        if (data == null || data.length < 0x200) {
            throw new PeLoadException("PE too small");
        }
        ByteBuffer bb = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        if (bb.getShort(0) != 0x5A4D) {
            throw new PeLoadException("missing MZ signature");
        }
        int peOff = bb.getInt(0x3C);
        if (peOff <= 0 || peOff + 0x108 >= data.length) {
            throw new PeLoadException("invalid PE header offset");
        }
        if (bb.getInt(peOff) != 0x00004550) {
            throw new PeLoadException("missing PE signature");
        }

        int coff = peOff + 4;
        int machine = u16(bb, coff);
        int numSections = u16(bb, coff + 2);
        int optSize = u16(bb, coff + 16);
        int characteristics = u16(bb, coff + 18);
        int opt = coff + 20;
        if (opt + optSize > data.length) {
            throw new PeLoadException("truncated optional header");
        }

        int magic = u16(bb, opt);
        boolean pe32Plus = magic == 0x20B;
        if (!pe32Plus && magic != 0x10B) {
            throw new PeLoadException("unsupported optional header magic 0x" + Integer.toHexString(magic));
        }

        int entryPointRva = u32(bb, opt + 16);
        long imageBase = pe32Plus ? u64(bb, opt + 24) : u32(bb, opt + 28) & 0xFFFFFFFFL;
        int sizeOfImage = u32(bb, opt + 56);
        int sizeOfHeaders = u32(bb, opt + 60);
        int subsystem = u16(bb, opt + 68);

        int dirBase = opt + (pe32Plus ? 112 : 96);
        int importDirRva = u32(bb, dirBase + DIR_IMPORT * 8);
        int importDirSize = u32(bb, dirBase + DIR_IMPORT * 8 + 4);
        int relocDirRva = u32(bb, dirBase + DIR_BASERELOC * 8);
        int relocDirSize = u32(bb, dirBase + DIR_BASERELOC * 8 + 4);
        int tlsDirRva = u32(bb, dirBase + DIR_TLS * 8);
        int tlsDirSize = u32(bb, dirBase + DIR_TLS * 8 + 4);
        int clrRva = u32(bb, dirBase + DIR_COM * 8);
        int clrSize = u32(bb, dirBase + DIR_COM * 8 + 4);

        int secOff = opt + optSize;
        List<Section> sections = new ArrayList<>(numSections);
        for (int i = 0; i < numSections; i++) {
            int s = secOff + i * 40;
            if (s + 40 > data.length) {
                throw new PeLoadException("truncated section table");
            }
            String name = readName(data, s, 8);
            int virtualSize = u32(bb, s + 8);
            int virtualAddress = u32(bb, s + 12);
            int rawSize = u32(bb, s + 16);
            int rawOff = u32(bb, s + 20);
            int chars = u32(bb, s + 36);
            sections.add(new Section(name, virtualAddress, virtualSize, rawOff, rawSize, chars));
        }

        if (entryPointRva == 0 || sizeOfImage <= 0) {
            throw new PeLoadException("invalid PE layout");
        }
        if (sizeOfImage > 96 * 1024 * 1024) {
            throw new PeLoadException("SizeOfImage too large: " + sizeOfImage);
        }
        if (!allowDll && (characteristics & IMAGE_FILE_DLL) != 0) {
            throw new PeLoadException("DLL images are not supported (use EXE)");
        }
        if (clrRva != 0 && clrSize != 0) {
            throw new PeLoadException(".NET / managed PE is not supported by native RunPE");
        }

        return new PeImage(
                data,
                pe32Plus,
                machine,
                characteristics,
                subsystem,
                imageBase,
                sizeOfImage,
                sizeOfHeaders,
                entryPointRva,
                importDirRva,
                importDirSize,
                relocDirRva,
                relocDirSize,
                tlsDirRva,
                tlsDirSize,
                sections);
    }

    boolean isAmd64() {
        return machine == MACHINE_AMD64;
    }

    boolean isDll() {
        return (characteristics & IMAGE_FILE_DLL) != 0;
    }

    boolean isGui() {
        return subsystem == IMAGE_SUBSYSTEM_WINDOWS_GUI;
    }

    /** Map file → preferred image layout (RVA == offset in returned buffer). */
    byte[] buildImageBuffer() {
        byte[] image = new byte[sizeOfImage];
        int hdr = Math.min(sizeOfHeaders, raw.length);
        System.arraycopy(raw, 0, image, 0, hdr);
        for (Section sec : sections) {
            if (sec.rawDataSize() <= 0 || sec.rawDataOffset() <= 0) {
                continue;
            }
            int copy = Math.min(sec.rawDataSize(), sec.virtualSize() > 0 ? sec.virtualSize() : sec.rawDataSize());
            if (sec.rawDataOffset() + copy > raw.length) {
                copy = Math.max(0, raw.length - sec.rawDataOffset());
            }
            if (copy <= 0) {
                continue;
            }
            int dst = sec.virtualAddress();
            if (dst < 0 || dst + copy > image.length) {
                continue;
            }
            System.arraycopy(raw, sec.rawDataOffset(), image, dst, copy);
        }
        return image;
    }

    private static int u16(ByteBuffer bb, int off) {
        return bb.getShort(off) & 0xFFFF;
    }

    private static int u32(ByteBuffer bb, int off) {
        return bb.getInt(off);
    }

    private static long u64(ByteBuffer bb, int off) {
        return bb.getLong(off);
    }

    private static String readName(byte[] data, int off, int len) {
        int end = off;
        while (end < off + len && data[end] != 0) {
            end++;
        }
        return new String(data, off, end - off);
    }
}
