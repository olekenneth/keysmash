// Code to type. `tokens` fall in the code rain (no spaces inside a token, shortest first);
// `snippets` are typed in the code sprint, written the way a formatter would leave them:
// no padding inside brackets and no trailing whitespace. Indentation is filled in for you.

export const CODE = {
  javascript: {
    name: "JavaScript",
    tokens: `if => {} [] () === !== const let for of in ++ -- && || ?? ?. ... return async await new this null true false
      else while break switch case throw try catch class extends import export default from function typeof
      i++ x=>x []; {}; (); a.b arr[0] fn() !ok x+=1 a&&b a||b a??b obj?.id ...args [a,b] {a,b} \`\${x}\`
      .map( .filter( .reduce( .then( .length .push( .join(",") .slice(0,1) JSON.parse( console.log( Object.keys(
      ()=>{} (a,b)=>a+b async()=>{} if(!x) for(;;) i<n; x===null "use␣strict" 'utf8' /^a+$/ #private @param
      Promise.all( Math.max( new␣Map() new␣Set() Date.now() await␣fetch(url) export␣default`,
    snippets: [
      `const sum = (list) => list.reduce((a, b) => a + b, 0);`,
      `function debounce(fn, ms) {\n  let timer;\n  return (...args) => {\n    clearTimeout(timer);\n    timer = setTimeout(() => fn(...args), ms);\n  };\n}`,
      `for (const [key, value] of Object.entries(config)) {\n  if (value === undefined) continue;\n  url.searchParams.set(key, String(value));\n}`,
      `export async function getJson(url) {\n  const res = await fetch(url);\n  if (!res.ok) throw new Error(\`HTTP \${res.status}\`);\n  return res.json();\n}`,
      `const unique = [...new Set(items.map((item) => item.id))];\nconst byId = new Map(items.map((item) => [item.id, item]));`,
      `class Counter {\n  #count = 0;\n  increment() {\n    return ++this.#count;\n  }\n}`,
      `const { name, age = 18, ...rest } = user ?? {};\nconsole.log(name?.trim() || "anonymous", age, rest);`,
      `try {\n  await save(draft);\n} catch (err) {\n  console.error("save failed:", err.message);\n} finally {\n  busy = false;\n}`,
    ],
  },
  python: {
    name: "Python",
    tokens: `if : def () [] {} == != in not and or is for while return None True False else elif import from as with
      class self try except raise pass lambda yield async await print( len( range( str( int( [] {} ()
      x[0] x[-1] x[1:] x[::2] f"{x}" __init__ __name__ "__main__" **kwargs *args a,b=b,a x+=1 i//2 2**8
      @property @staticmethod ->None :int :str [x␣for␣x␣in␣xs] {k:v} .items() .append( .join( .split(",")
      .strip() .get(key) os.path sys.argv open(path) enumerate( zip(a,b) isinstance( not␣in is␣None #todo`,
    snippets: [
      `def fib(n):\n    a, b = 0, 1\n    for _ in range(n):\n        a, b = b, a + b\n    return a`,
      `with open(path, encoding="utf-8") as f:\n    lines = [line.strip() for line in f if line.strip()]`,
      `class Point:\n    def __init__(self, x, y):\n        self.x = x\n        self.y = y\n\n    def __repr__(self):\n        return f"Point({self.x}, {self.y})"`,
      `counts = {}\nfor word in text.split():\n    counts[word] = counts.get(word, 0) + 1\ntop = sorted(counts.items(), key=lambda kv: -kv[1])[:10]`,
      `try:\n    value = int(raw)\nexcept ValueError as err:\n    raise SystemExit(f"not a number: {raw!r}") from err`,
      `if __name__ == "__main__":\n    import sys\n    main(sys.argv[1:])`,
      `async def fetch_all(urls):\n    async with aiohttp.ClientSession() as session:\n        return await asyncio.gather(*(get(session, u) for u in urls))`,
    ],
  },
  rust: {
    name: "Rust",
    tokens: `fn let mut -> => :: & * {} () [] <> ; if else match for in while loop return pub use mod impl struct enum
      trait self Self true false None Some( Ok( Err( as ref move where dyn const static unsafe async await
      &str &mut &self Vec<T> Option<T> Result<T,E> Box<dyn␣Error> 'a 'static #[derive(Debug)] #[test] |x| ||
      x? .unwrap() .iter() .map(|x| .collect() .len() .clone() .into() .as_str() .push( .is_some() ..=
      0..n println!( format!( vec![] assert_eq!( String::new() Vec::new() impl<T> pub(crate) u8 u32 i64 usize
      f64 _=> if␣let Some(x) Ok(()) &[u8] *mut␣T <T:Clone> mod␣tests use␣std::fmt;`,
    snippets: [
      `fn main() {\n    let names = vec!["Ada", "Linus", "Grace"];\n    for (i, name) in names.iter().enumerate() {\n        println!("{i}: {name}");\n    }\n}`,
      `#[derive(Debug, Clone, PartialEq)]\npub struct Point {\n    pub x: f64,\n    pub y: f64,\n}`,
      `impl Point {\n    pub fn distance(&self, other: &Point) -> f64 {\n        ((self.x - other.x).powi(2) + (self.y - other.y).powi(2)).sqrt()\n    }\n}`,
      `fn parse(input: &str) -> Result<u32, String> {\n    input.trim().parse::<u32>().map_err(|e| format!("bad number: {e}"))\n}`,
      `match stack.pop() {\n    Some(top) if top > 0 => total += top,\n    Some(_) => continue,\n    None => break,\n}`,
      `let evens: Vec<u64> = (1..=100).filter(|n| n % 2 == 0).map(|n| n * n).collect();`,
      `pub fn longest<'a>(a: &'a str, b: &'a str) -> &'a str {\n    if a.len() >= b.len() { a } else { b }\n}`,
    ],
  },
  go: {
    name: "Go",
    tokens: `func := = == != && || ! <- {} () [] if else for range return var const type struct interface map chan go
      defer select switch case default package import nil true false err error string int bool byte
      err!=nil :=range []string []byte map[string]int chan<- <-ch make( len( append( fmt.Println( fmt.Errorf(
      &x *p x++ i<n; func() func(w,r) ctx.Done() errors.New( strings.Split( os.Exit(1) time.Second
      if␣err!=nil{ return␣nil,err _,ok:= json:"id" %v %d %s \`raw\` go␣func(){ }() struct{} interface{}`,
    snippets: [
      `func main() {\n\tfor i, arg := range os.Args[1:] {\n\t\tfmt.Printf("%d: %s\\n", i, arg)\n\t}\n}`,
      `data, err := os.ReadFile(path)\nif err != nil {\n\treturn nil, fmt.Errorf("read %s: %w", path, err)\n}`,
      `type Server struct {\n\tAddr    string\n\tTimeout time.Duration\n\tmu      sync.Mutex\n}`,
      `func (s *Server) Handle(w http.ResponseWriter, r *http.Request) {\n\tw.Header().Set("Content-Type", "application/json")\n\tjson.NewEncoder(w).Encode(map[string]bool{"ok": true})\n}`,
      `select {\ncase msg := <-inbox:\n\thandle(msg)\ncase <-ctx.Done():\n\treturn ctx.Err()\n}`,
      `counts := make(map[string]int)\nfor _, word := range strings.Fields(text) {\n\tcounts[strings.ToLower(word)]++\n}`,
    ],
  },
};

for (const lang of Object.values(CODE)) {
  // "␣" stands for a space in the token lists above (they are split on whitespace).
  lang.tokens = [...new Set(lang.tokens.split(/\s+/).filter(Boolean))].map((t) => t.replaceAll("␣", " ")).sort((a, b) => a.length - b.length);
}

export const DEFAULT_CODE = "javascript";
