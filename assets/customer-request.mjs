// No automatic retry: an interrupted mutation may already have committed server-side.
export async function customerFetch(url,options={},fetcher=fetch){
 try{return await fetcher(url,{...options,signal:options.signal||AbortSignal.timeout(90000)});}
 catch{throw Error('The connection was interrupted. The server may have saved the request. Keep any unsaved text, refresh the saved status, then retry only if needed.');}
}
// Awaited work with no timeout (a sign-in check, a config fetch, a CDN
// module import) can hang forever and leave a loading message on screen.
// Race it so the caller gets a plain error it can show instead of hanging.
export function withTimeout(promise,ms,message){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(message)),ms);})]).finally(()=>clearTimeout(timer));}
