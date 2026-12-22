// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
class Program {
 static void Main() {
  foreach(var literal in new[]{"2026-10-21T16:31:23.9607327+00:00","2026-10-22T00:31:23.9607327+08:00","2026-10-21T16:31:23.0000001Z"}) {
   var json=JsonConvert.SerializeObject(new {processStartUtc=literal,deadlineUtc=literal});
   var old=JObject.Parse(json);
   JObject fixedValue;
   using(var reader=new JsonTextReader(new StringReader(json)){DateParseHandling=DateParseHandling.None}) fixedValue=JObject.Load(reader);
   long expected=DateTimeOffset.Parse(literal).UtcDateTime.Ticks;
   long oldTicks=DateTimeOffset.Parse((string)old["processStartUtc"]).UtcDateTime.Ticks;
   long fixedTicks=DateTimeOffset.Parse((string)fixedValue["processStartUtc"]).UtcDateTime.Ticks;
   if(fixedValue["processStartUtc"].Type!=JTokenType.String || (string)fixedValue["processStartUtc"]!=literal || fixedTicks!=expected || (string)fixedValue["deadlineUtc"]!=literal) throw new Exception("DateParseHandling.None regression");
   if(oldTicks==expected) throw new Exception("Expected old fractional precision loss not reproduced");
   Console.WriteLine(JsonConvert.SerializeObject(new {literal,oldType=old["processStartUtc"].Type.ToString(),oldConverted=(string)old["processStartUtc"],expectedTicks=expected,oldTicks,fixedType=fixedValue["processStartUtc"].Type.ToString(),fixedTicks,guardUnchanged=true}));
  }
 }
}
