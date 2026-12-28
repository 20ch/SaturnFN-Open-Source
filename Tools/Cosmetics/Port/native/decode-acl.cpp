#include <acl/decompression/decompress.h>
#include <acl/core/compressed_tracks.h>
#include <acl/core/track_writer.h>
#include <rtm/quatf.h>
#include <rtm/vector4f.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>
#include <fstream>
#include <iterator>
#include <stdexcept>
#include <vector>

// Output ACLD: u32 tag, u32 track count, u32 frame count, float sample rate,
// then frame-major / track-major floats: quaternion XYZW, translation XYZ, scale XYZ.
struct writer : acl::track_writer {
    std::vector<float> pose;
    std::vector<float> reference;
    explicit writer(uint32_t n) : pose(size_t(n) * 10, 0.0f) {
        for (uint32_t i = 0; i < n; ++i) {
            pose[i * 10 + 3] = 1.0f;
            pose[i * 10 + 7] = pose[i * 10 + 8] = pose[i * 10 + 9] = 1.0f;
        }
    }
    void RTM_SIMD_CALL write_rotation(uint32_t i, rtm::quatf_arg0 q) {
        rtm::quat_store(q, pose.data() + i * 10);
    }
    void RTM_SIMD_CALL write_translation(uint32_t i, rtm::vector4f_arg0 v) {
        rtm::vector_store3(v, pose.data() + i * 10 + 4);
    }
    void RTM_SIMD_CALL write_scale(uint32_t i, rtm::vector4f_arg0 v) {
        rtm::vector_store3(v, pose.data() + i * 10 + 7);
    }
    static constexpr acl::default_sub_track_mode get_default_rotation_mode() { return acl::default_sub_track_mode::variable; }
    static constexpr acl::default_sub_track_mode get_default_translation_mode() { return acl::default_sub_track_mode::variable; }
    static constexpr acl::default_sub_track_mode get_default_scale_mode() { return acl::default_sub_track_mode::variable; }
    rtm::quatf get_variable_default_rotation(uint32_t i) const {
        const auto* v = reference.data() + i * 10;
        return rtm::quat_set(v[0], v[1], v[2], v[3]);
    }
    rtm::vector4f get_variable_default_translation(uint32_t i) const {
        const auto* v = reference.data() + i * 10 + 4;
        return rtm::vector_set(v[0], v[1], v[2]);
    }
    rtm::vector4f get_variable_default_scale(uint32_t i) const {
        const auto* v = reference.data() + i * 10 + 7;
        return rtm::vector_set(v[0], v[1], v[2]);
    }
};

struct curve_writer : acl::track_writer {
    std::vector<float> values;
    explicit curve_writer(uint32_t count) : values(count) {}
    void RTM_SIMD_CALL write_float1(uint32_t i, rtm::scalarf_arg0 value) { values[i] = rtm::scalar_cast(value); }
};

int main(int argc, char** argv) {
    if (argc != 3 && argc != 4) { std::fprintf(stderr, "Usage: decode-acl <uasset-or-acl> <output> [reference-pose]\n"); return 2; }
    void* aligned = nullptr;
    try {
        std::ifstream input(argv[1], std::ios::binary);
        if (!input) throw std::runtime_error("cannot open input");
        std::vector<char> file((std::istreambuf_iterator<char>(input)), {});
        size_t offset = file.size();
        uint32_t size = 0;
        for (size_t p = 8; p + 24 <= file.size(); ++p) {
            uint32_t tag; std::memcpy(&tag, file.data() + p, 4);
            if (tag != 0xac11ac11) continue;
            std::memcpy(&size, file.data() + p - 8, 4);
            if (size >= 32 && p - 8 + size <= file.size()) { offset = p - 8; break; }
        }
        if (offset == file.size()) throw std::runtime_error("no bounded ACL compressed_tracks buffer found");
        if (posix_memalign(&aligned, 64, size_t(size) + 64)) throw std::bad_alloc();
        std::memset(aligned, 0, size_t(size) + 64);
        std::memcpy(aligned, file.data() + offset, size);
        acl::error_result error;
        const auto* tracks = acl::make_compressed_tracks(aligned, &error);
        if (!tracks || error.any()) throw std::runtime_error(error.c_str());
        error = tracks->is_valid(true);
        if (error.any()) throw std::runtime_error(error.c_str());
        const bool curves = tracks->get_track_type() == acl::track_type8::float1f;
        if (!curves && tracks->get_track_type() != acl::track_type8::qvvf) throw std::runtime_error("expected transforms or scalar curves");
        if (tracks->has_database()) throw std::runtime_error("ACL database is required, standalone decode refused");
        const uint32_t count = tracks->get_num_tracks();
        const uint32_t frames = tracks->get_num_samples_per_track();
        const float rate = tracks->get_sample_rate();
        if (!count || count > 10000 || !frames || frames > 100000 || !std::isfinite(rate) || rate <= 0) throw std::runtime_error("unreasonable animation dimensions");
        acl::decompression_context<acl::decompression_settings> context;
        if (!context.initialize(*tracks)) throw std::runtime_error("ACL decompression initialization failed");
        std::ofstream output(argv[2], std::ios::binary);
        if (!output) throw std::runtime_error("cannot create output");
        const uint32_t magic = curves ? 0x434c4341 : 0x444c4341;
        output.write(reinterpret_cast<const char*>(&magic), 4);
        output.write(reinterpret_cast<const char*>(&count), 4);
        output.write(reinterpret_cast<const char*>(&frames), 4);
        output.write(reinterpret_cast<const char*>(&rate), 4);
        writer decoded(count);
        curve_writer scalar(count);
        decoded.reference = decoded.pose;
        if (!curves && argc == 4) {
            std::ifstream pose(argv[3], std::ios::binary);
            const auto bytes = decoded.reference.size() * sizeof(float);
            if (!pose.read(reinterpret_cast<char*>(decoded.reference.data()), bytes) || pose.peek() != EOF)
                throw std::runtime_error("reference pose size disagrees with the ACL track count");
        } else if (!curves && unsigned(tracks->get_version()) >= 10 && !tracks->has_trivial_default_values()) {
            throw std::runtime_error("ACL clip requires its reference pose");
        } else if (!curves) {
            for (uint32_t i = 0; i < count; ++i)
                for (uint32_t axis = 0; axis < 3; ++axis) decoded.reference[i * 10 + 7 + axis] = tracks->get_default_scale();
        }
        double max_q_error = 0;
        for (uint32_t f = 0; f < frames; ++f) {
            context.seek(float(f) / rate, acl::sample_rounding_policy::nearest);
            if (curves) {
                context.decompress_tracks(scalar);
                for (float value : scalar.values) if (!std::isfinite(value)) throw std::runtime_error("nonfinite curve value");
                output.write(reinterpret_cast<const char*>(scalar.values.data()), scalar.values.size() * sizeof(float));
                continue;
            }
            context.decompress_tracks(decoded);
            for (uint32_t i = 0; i < count; ++i) {
                const float* q = decoded.pose.data() + i * 10;
                for (unsigned j = 0; j < 10; ++j) if (!std::isfinite(q[j])) throw std::runtime_error("nonfinite pose value");
                const double norm = double(q[0])*q[0] + double(q[1])*q[1] + double(q[2])*q[2] + double(q[3])*q[3];
                max_q_error = std::fmax(max_q_error, std::fabs(norm - 1.0));
                if (std::fabs(norm - 1.0) > 0.01) throw std::runtime_error("non-unit decoded quaternion");
            }
            output.write(reinterpret_cast<const char*>(decoded.pose.data()), decoded.pose.size() * sizeof(float));
        }
        if (!output.good()) throw std::runtime_error("failed writing decoded pose data");
        std::printf("{\"offset\":%zu,\"aclSize\":%u,\"version\":%u,\"tracks\":%u,\"frames\":%u,\"sampleRate\":%.9g,\"duration\":%.9g,\"maxQuaternionNormError\":%.9g,\"hashValid\":true}\n", offset, size, unsigned(tracks->get_version()), count, frames, rate, tracks->get_duration(), max_q_error);
        std::free(aligned); return 0;
    } catch (const std::exception& e) {
        std::free(aligned); std::fprintf(stderr, "%s\n", e.what()); return 1;
    }
}
