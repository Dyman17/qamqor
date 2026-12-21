// Minimal streaming JSON reader for server answers (no heap, no recursion beyond kMaxDepth, no DOM). Portable, host-tested.
// It validates the WHOLE document (balanced, well-formed strings / numbers / literals) and reports every scalar leaf with its path,
// e.g. "pending[0].cmdSeq". Strings are NOT unescaped: leaf.hasEscape tells the consumer, who rejects escapes in fields where none are expected.
// Not a general parser: integers up to int64, other numbers are reported as non-integers (value in `dbl`), \u escapes are only validated.
#pragma once
#include <stddef.h>
#include <stdint.h>
namespace qcfw {

constexpr size_t kJsonMaxDepth = 8;
constexpr size_t kJsonPathMax = 64;

struct JsonLeaf {
  enum Type : uint8_t { STRING, NUMBER, BOOL, NUL } type = NUL;
  const char* path = nullptr;            // NUL-terminated, valid during the callback only
  const char* str = nullptr; size_t strLen = 0; bool hasEscape = false;   // STRING: raw bytes between the quotes
  bool isInt = false; int64_t i = 0; double dbl = 0;                      // NUMBER
  bool b = false;                                                         // BOOL
};

class IJsonVisitor {
 public:
  virtual ~IJsonVisitor() {}
  virtual void leaf(const JsonLeaf& l) = 0;
  // Called when an object or array starts (path of the container; "" for the root). Optional.
  virtual void open(const char* path, bool isArray) { (void)path; (void)isArray; }
};

enum class JsonStatus : uint8_t { OK, SYNTAX, TOO_DEEP, PATH_TOO_LONG, TRAILING };
JsonStatus jsonParse(const char* s, size_t n, IJsonVisitor* v);

// path comparison helper: true when the leaf path equals `p` exactly
bool jsonPathIs(const JsonLeaf& l, const char* p);
// "name[<index>].field" -> index (>= 0) when the path starts with `prefix` followed by "[idx]." and the rest equals `field`; -1 otherwise
int jsonIndexedField(const JsonLeaf& l, const char* prefix, const char* field);

}  // namespace qcfw
